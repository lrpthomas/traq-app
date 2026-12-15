package com.lrpdm.fieldtools

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.hardware.GeomagneticField
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.opengl.GLES11Ext
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Gravity
import android.view.Surface
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.ar.core.ArCoreApk
import com.google.ar.core.Config
import com.google.ar.core.Coordinates2d
import com.google.ar.core.InstantPlacementPoint
import com.google.ar.core.Plane
import com.google.ar.core.Point
import com.google.ar.core.Session
import com.google.ar.core.TrackingState
import org.json.JSONObject
import java.lang.ref.WeakReference
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10

/**
 * Foreground, explicit capture only. Camera frames and continuous sensor streams are never stored.
 */
class FieldToolCaptureActivity : AppCompatActivity(), SensorEventListener, LocationListener {

    companion object {
        const val EXTRA_KIND = "com.lrpdm.fieldtools.EXTRA_KIND"
        const val EXTRA_PURPOSE = "com.lrpdm.fieldtools.EXTRA_PURPOSE"
        const val EXTRA_READING_JSON = "com.lrpdm.fieldtools.EXTRA_READING_JSON"

        private var activeRef: WeakReference<FieldToolCaptureActivity>? = null

        fun hasActiveInstance(): Boolean = activeRef?.get()?.let { !it.isFinishing && !it.isDestroyed } == true

        fun cancelActive() {
            activeRef?.get()?.finishWithReading(null)
        }
    }

    private lateinit var kind: String
    private var purpose: String? = null

    private lateinit var statusView: TextView
    private lateinit var valueView: TextView
    private var longEdgeRadio: RadioButton? = null
    private var shortEdgeRadio: RadioButton? = null
    private var arSurfaceView: GLSurfaceView? = null
    private var arContainer: FrameLayout? = null

    private val mainHandler = Handler(Looper.getMainLooper())
    private var sensorManager: SensorManager? = null
    private var locationManager: LocationManager? = null

    private var running = false
    private var finished = false
    private var longEdge = true
    private var zeroDegrees = 0.0
    private var rawDegrees: Double? = null
    private var candidate: JSONObject? = null
    private var sampleTimeMs: Long? = null

    // Level stillness & fallback sensors
    private var lastLinearAccelMs = 0L
    private var isDeviceStill = true
    private var latestAccel: FloatArray? = null
    private var latestMag: FloatArray? = null
    private var lastMagAccuracy = SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM

    // Compass declination
    private var lastLocation: Location? = null

    // ARCore state
    private var arSession: Session? = null
    private var arRenderer: ArBackgroundRenderer? = null
    private var arSessionId = UUID.randomUUID().toString()
    private val arSamples = mutableListOf<Pair<FloatArray, ArEndpoint>>()
    private val pendingMarkPoint = AtomicBoolean(false)
    private var lastArTracking = ""
    private var arViewWidth = 0
    private var arViewHeight = 0
    private var arDisplayRotation = Surface.ROTATION_0
    private var arInstallRequested = false

    private val expireRunnable = object : Runnable {
        override fun run() {
            expireStaleReading()
            if (!finished) {
                mainHandler.postDelayed(this, 1000L)
            }
        }
    }

    private val cameraPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) {
            startArCoreFlow()
        } else {
            statusView.text = "Camera permission denied. Manual measurement entry remains available."
        }
    }

    private val locationPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val granted = grants[Manifest.permission.ACCESS_FINE_LOCATION] == true ||
            grants[Manifest.permission.ACCESS_COARSE_LOCATION] == true
        if (kind == "compass") {
            startCompassSensors(hasLocationAccess = granted)
        } else if (kind == "elevation") {
            if (granted) {
                startElevationLocation()
            } else {
                statusView.text = "Location permission denied or restricted. Manual entry remains available."
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        activeRef = WeakReference(this)

        kind = intent.getStringExtra(EXTRA_KIND) ?: ""
        purpose = intent.getStringExtra(EXTRA_PURPOSE)
        if (!FieldToolsMath.isSupportedKind(kind)) {
            finishWithReading(null)
            return
        }

        sensorManager = getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        locationManager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager

        buildUi()
        mainHandler.postDelayed(expireRunnable, 1000L)
    }

    private fun buildUi() {
        val density = resources.displayMetrics.density
        fun dp(v: Int): Int = (v * density).toInt()

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#11202C"))
            setPadding(dp(16), dp(24), dp(16), dp(16))
        }

        val titleText = when (kind) {
            "measure" -> when (purpose) {
                "height" -> "Check vertical height"
                "diameter" -> "Estimate trunk diameter"
                else -> "Camera tape measure"
            }
            "level" -> "Level"
            "compass" -> "Compass"
            "elevation" -> "Elevation"
            else -> kind
        }

        val titleView = TextView(this).apply {
            text = titleText
            textSize = 22f
            setTypeface(null, Typeface.BOLD)
            setTextColor(Color.parseColor("#F4F8FC"))
        }
        root.addView(titleView)

        if (kind == "measure") {
            val container = FrameLayout(this).apply {
                setBackgroundColor(Color.BLACK)
            }
            val glView = GLSurfaceView(this).apply {
                preserveEGLContextOnPause = true
                setEGLContextClientVersion(2)
                setEGLConfigChooser(8, 8, 8, 8, 16, 0)
            }
            val renderer = ArBackgroundRenderer()
            glView.setRenderer(renderer)
            glView.renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY
            arSurfaceView = glView
            arRenderer = renderer
            container.addView(
                glView,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
            val crosshair = TextView(this).apply {
                text = "+"
                textSize = 36f
                setTextColor(Color.YELLOW)
                gravity = Gravity.CENTER
            }
            container.addView(
                crosshair,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.CENTER
                )
            )
            arContainer = container
            val previewHeight = (resources.displayMetrics.heightPixels * 0.28f).toInt().coerceAtLeast(dp(180))
            root.addView(container, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, previewHeight).apply {
                topMargin = dp(10)
            })
        }

        val infoLayout = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
        }

        if (kind == "measure") {
            val instructions = TextView(this).apply {
                textSize = 13f
                setTextColor(Color.parseColor("#CBD8E3"))
                text = when (purpose) {
                    "height" -> "Aim at the uphill ground reference, then at the measurement point on the trunk. This checks vertical height; leaning stems need an appropriate manual reference."
                    "diameter" -> "Aim at two visible trunk edges at the confirmed height. This is an edge-to-edge estimate, not a tape wrap or a scan of the hidden trunk."
                    else -> "Scan a textured surface. Aim the center crosshair at each endpoint. Keep the camera in the same tracking session."
                }
                setPadding(0, dp(8), 0, dp(8))
            }
            infoLayout.addView(instructions)
        }

        valueView = TextView(this).apply {
            text = "—"
            textSize = 30f
            typeface = Typeface.MONOSPACE
            setTextColor(Color.WHITE)
            setPadding(0, dp(8), 0, dp(4))
        }
        infoLayout.addView(valueView)

        statusView = TextView(this).apply {
            text = "Tap Start to request the required sensor. Record explicitly to use a reading."
            textSize = 15f
            setTextColor(Color.parseColor("#DCE7F0"))
            setPadding(0, dp(4), 0, dp(10))
        }
        infoLayout.addView(statusView)

        if (kind == "level") {
            val group = RadioGroup(this).apply {
                orientation = RadioGroup.HORIZONTAL
            }
            val longBtn = RadioButton(this).apply {
                id = View.generateViewId()
                text = "Long edge"
                setTextColor(Color.WHITE)
                isChecked = true
            }
            val shortBtn = RadioButton(this).apply {
                id = View.generateViewId()
                text = "Short edge"
                setTextColor(Color.WHITE)
                setPadding(dp(16), 0, 0, 0)
            }
            group.addView(longBtn)
            group.addView(shortBtn)
            group.setOnCheckedChangeListener { _, checkedId ->
                longEdge = checkedId == longBtn.id
                clearReading()
                zeroDegrees = 0.0
            }
            longEdgeRadio = longBtn
            shortEdgeRadio = shortBtn
            infoLayout.addView(group)
        }

        val scroll = ScrollView(this).apply {
            addView(infoLayout)
        }
        root.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        fun makeButton(label: String, onClick: () -> Unit): Button {
            return Button(this).apply {
                text = label
                isAllCaps = false
                minHeight = dp(48)
                setTextColor(Color.WHITE)
                setBackgroundColor(Color.parseColor("#18384B"))
                setOnClickListener { onClick() }
            }
        }

        val actionRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(6)
            }
            addView(makeButton("Start") { onStartClicked() }, lp)
            if (kind == "measure") {
                addView(makeButton("Mark point") { onMarkPointClicked() }, lp)
            }
            if (kind == "level") {
                addView(makeButton("Zero") { onSetZeroClicked() }, lp)
            }
            addView(makeButton("Reset") { onResetClicked() }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        root.addView(actionRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })

        val bottomRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            val leftLp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginEnd = dp(6)
            }
            addView(makeButton("Record reading") { onRecordClicked() }, leftLp)
            addView(makeButton("Cancel") { finishWithReading(null) }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        }
        root.addView(bottomRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            topMargin = dp(8)
        })

        setContentView(root)
    }

    private fun onStartClicked() {
        if (running) return
        clearReading()
        zeroDegrees = 0.0
        when (kind) {
            "measure" -> startMeasure()
            "level" -> startLevel()
            "compass" -> startCompass()
            "elevation" -> startElevation()
        }
    }

    private fun startLevel() {
        val mgr = sensorManager
        if (mgr == null) {
            statusView.text = "Device motion unavailable. Manual entry remains available in the app."
            return
        }
        val gravitySensor = mgr.getDefaultSensor(Sensor.TYPE_GRAVITY)
        val rotSensor = mgr.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        val accelSensor = mgr.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val primary = gravitySensor ?: rotSensor ?: accelSensor
        if (primary == null) {
            statusView.text = "Device motion unavailable. Manual entry remains available in the app."
            return
        }
        running = true
        isDeviceStill = true
        mgr.registerListener(this, primary, SensorManager.SENSOR_DELAY_UI)
        mgr.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)?.let {
            mgr.registerListener(this, it, SensorManager.SENSOR_DELAY_UI)
        }
        statusView.text = "Hold the device still along the surface…"
    }

    private fun startCompass() {
        val fineGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineGranted && !coarseGranted) {
            locationPermissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
            )
        } else {
            startCompassSensors(hasLocationAccess = true)
        }
    }

    @SuppressLint("MissingPermission")
    private fun startCompassSensors(hasLocationAccess: Boolean) {
        val mgr = sensorManager
        if (mgr == null) {
            statusView.text = "Compass sensor is unavailable on this device."
            return
        }
        val rot = mgr.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR)
        val mag = mgr.getDefaultSensor(Sensor.TYPE_MAGNETIC_FIELD)
        val accel = mgr.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        if (rot == null && (mag == null || accel == null)) {
            statusView.text = "Compass is unavailable on this device. Manual entry remains available."
            return
        }
        running = true
        if (rot != null) {
            mgr.registerListener(this, rot, SensorManager.SENSOR_DELAY_UI)
        }
        if (mag != null) {
            mgr.registerListener(this, mag, SensorManager.SENSOR_DELAY_UI)
        }
        if (accel != null && rot == null) {
            mgr.registerListener(this, accel, SensorManager.SENSOR_DELAY_UI)
        }
        if (hasLocationAccess) {
            seedLastLocation()
        }
        statusView.text = "Keep clear of magnetic interference. Waiting for a calibrated heading…"
    }

    private fun startElevation() {
        val fineGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
        val coarseGranted = ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        if (!fineGranted && !coarseGranted) {
            locationPermissionLauncher.launch(
                arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION)
            )
            return
        }
        startElevationLocation()
    }

    @SuppressLint("MissingPermission")
    private fun startElevationLocation() {
        val lm = locationManager
        if (lm == null) {
            statusView.text = "Location services are unavailable."
            return
        }
        val gpsEnabled = runCatching { lm.isProviderEnabled(LocationManager.GPS_PROVIDER) }.getOrDefault(false)
        val fusedEnabled = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            runCatching { lm.isProviderEnabled(LocationManager.FUSED_PROVIDER) }.getOrDefault(false)
        if (!gpsEnabled && !fusedEnabled) {
            statusView.text = "Location services are disabled. Enable GPS or use manual entry."
            return
        }
        running = true
        if (gpsEnabled) {
            lm.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, this, Looper.getMainLooper())
        }
        if (fusedEnabled) {
            lm.requestLocationUpdates(LocationManager.FUSED_PROVIDER, 1000L, 0f, this, Looper.getMainLooper())
        }
        statusView.text = "Waiting for GPS elevation and vertical accuracy…"
    }

    @SuppressLint("MissingPermission")
    private fun seedLastLocation() {
        val lm = locationManager ?: return
        val providers = listOfNotNull(
            LocationManager.GPS_PROVIDER,
            LocationManager.NETWORK_PROVIDER,
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) LocationManager.FUSED_PROVIDER else null
        )
        for (provider in providers) {
            val loc = runCatching { lm.getLastKnownLocation(provider) }.getOrNull()
            if (loc != null) {
                lastLocation = loc
                break
            }
        }
    }

    private fun startMeasure() {
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            return
        }
        startArCoreFlow()
    }

    private fun startArCoreFlow() {
        val availability = try {
            ArCoreApk.getInstance().checkAvailability(this)
        } catch (_: Throwable) {
            ArCoreApk.Availability.UNSUPPORTED_DEVICE_NOT_CAPABLE
        }
        if (availability.isTransient) {
            statusView.text = "Checking ARCore availability…"
            mainHandler.postDelayed({
                if (!finished) startArCoreFlow()
            }, 250L)
            return
        }
        if (!availability.isSupported) {
            statusView.text = "ARCore measurement is unavailable on this device or emulator. Cancel to return to manual entry."
            return
        }
        try {
            val installStatus = ArCoreApk.getInstance().requestInstall(this, !arInstallRequested)
            if (installStatus == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                arInstallRequested = true
                statusView.text = "Google Play Services for AR installation requested. Tap Start once installed."
                return
            }
            val session = arSession ?: Session(this).also { created ->
                val config = Config(created).apply {
                    planeFindingMode = Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL
                }
                created.configure(config)
                arSession = created
            }
            session.resume()
            arSessionId = UUID.randomUUID().toString()
            arSamples.clear()
            lastArTracking = ""
            running = true
            arSurfaceView?.onResume()
            statusView.text = "Scan the surface until tracking is normal, then mark two endpoints."
        } catch (_: Throwable) {
            stopArSession()
            statusView.text = "ARCore measurement could not start on this device. Cancel to use manual entry."
        }
    }

    private fun onMarkPointClicked() {
        if (kind != "measure") return
        if (!running || arSession == null) {
            statusView.text = "Start AR capture first."
            return
        }
        pendingMarkPoint.set(true)
    }

    private fun onSetZeroClicked() {
        if (kind != "level") return
        val deg = rawDegrees
        val t = sampleTimeMs
        if (!running || deg == null || t == null || !FieldToolsMath.isFresh(System.currentTimeMillis() - t, 1000L)) {
            statusView.text = "A fresh still reading is required for zero."
            return
        }
        zeroDegrees = deg
        candidate = null
        statusView.text = "Relative zero set. Wait for the next reading."
    }

    private fun onResetClicked() {
        stopCapture()
        statusView.text = "Reset. Start a new capture when ready."
    }

    private fun onRecordClicked() {
        val current = candidate
        if (current == null) {
            statusView.text = "No usable reading. Start and capture first."
            return
        }
        if (kind == "measure") {
            if (!running || arSamples.size != 2) {
                resetPoints()
                statusView.text = "Tracking changed. Retake both endpoints."
                return
            }
        } else {
            val t = sampleTimeMs
            val maxAge = if (kind == "elevation") FieldToolsMath.MAX_ELEVATION_AGE_MS else FieldToolsMath.MAX_SENSOR_AGE_MS
            if (t == null || !FieldToolsMath.isFresh(System.currentTimeMillis() - t, maxAge)) {
                clearReading()
                statusView.text = "Reading is stale. Capture again."
                return
            }
        }
        finishWithReading(current)
    }

    override fun onSensorChanged(event: SensorEvent) {
        if (!running) return
        val now = System.currentTimeMillis()
        when (kind) {
            "level" -> handleLevelSensor(event, now)
            "compass" -> handleCompassSensor(event, now)
        }
    }

    private fun handleLevelSensor(event: SensorEvent, nowMs: Long) {
        if (event.sensor.type == Sensor.TYPE_LINEAR_ACCELERATION) {
            isDeviceStill = FieldToolsMath.isStill(
                event.values[0].toDouble(),
                event.values[1].toDouble(),
                event.values[2].toDouble()
            )
            lastLinearAccelMs = nowMs
            if (!isDeviceStill) {
                clearReading()
                statusView.text = "Hold the phone still. No current reading."
            }
            return
        }

        if (nowMs - lastLinearAccelMs <= 1000L && !isDeviceStill) {
            return
        }

        val gravityVector: Triple<Double, Double, Double>? = when (event.sensor.type) {
            Sensor.TYPE_GRAVITY, Sensor.TYPE_ACCELEROMETER -> Triple(
                event.values[0].toDouble(),
                event.values[1].toDouble(),
                event.values[2].toDouble()
            )
            Sensor.TYPE_ROTATION_VECTOR -> {
                val r = FloatArray(9)
                SensorManager.getRotationMatrixFromVector(r, event.values)
                Triple(r[6].toDouble(), r[7].toDouble(), r[8].toDouble())
            }
            else -> null
        }

        val vec = gravityVector ?: return
        val raw = FieldToolsMath.computeInclinationDeg(vec.first, vec.second, vec.third, longEdge) ?: return
        rawDegrees = raw
        sampleTimeMs = nowMs
        val value = raw - zeroDegrees
        candidate = FieldToolsMath.buildEnvelope(
            kind = "level",
            value = value,
            method = "android-sensor-level",
            details = FieldToolsMath.buildLevelDetails(longEdge, raw, zeroDegrees),
            capturedAtIso = FieldToolsMath.formatIsoUtc(nowMs)
        )
        showValue(value, "Live inclination estimate. Relative zero clears on reset, axis change or background.")
    }

    private fun handleCompassSensor(event: SensorEvent, nowMs: Long) {
        if (event.sensor.type == Sensor.TYPE_MAGNETIC_FIELD) {
            lastMagAccuracy = event.accuracy
            latestMag = event.values.copyOf()
        } else if (event.sensor.type == Sensor.TYPE_ACCELEROMETER) {
            latestAccel = event.values.copyOf()
        }

        if (lastMagAccuracy == SensorManager.SENSOR_STATUS_UNRELIABLE ||
            lastMagAccuracy == SensorManager.SENSOR_STATUS_NO_CONTACT
        ) {
            statusView.text = "Compass calibration needed (figure-8 motion). Waiting for reliable heading…"
            return
        }

        val rotationMatrix = FloatArray(9)
        val hasMatrix = when (event.sensor.type) {
            Sensor.TYPE_ROTATION_VECTOR -> {
                SensorManager.getRotationMatrixFromVector(rotationMatrix, event.values)
                true
            }
            Sensor.TYPE_MAGNETIC_FIELD, Sensor.TYPE_ACCELEROMETER -> {
                val a = latestAccel
                val m = latestMag
                a != null && m != null && SensorManager.getRotationMatrix(rotationMatrix, null, a, m)
            }
            else -> false
        }
        if (!hasMatrix) return

        val remapped = FloatArray(9)
        val rotation = currentDisplayRotation()
        val mapped = when (rotation) {
            Surface.ROTATION_90 -> SensorManager.remapCoordinateSystem(rotationMatrix, SensorManager.AXIS_Y, SensorManager.AXIS_MINUS_X, remapped)
            Surface.ROTATION_180 -> SensorManager.remapCoordinateSystem(rotationMatrix, SensorManager.AXIS_MINUS_X, SensorManager.AXIS_MINUS_Y, remapped)
            Surface.ROTATION_270 -> SensorManager.remapCoordinateSystem(rotationMatrix, SensorManager.AXIS_MINUS_Y, SensorManager.AXIS_X, remapped)
            else -> {
                rotationMatrix.copyInto(remapped)
                true
            }
        }
        if (!mapped) return

        val orientation = FloatArray(3)
        SensorManager.getOrientation(remapped, orientation)
        val declination = lastLocation?.let { loc ->
            GeomagneticField(
                loc.latitude.toFloat(),
                loc.longitude.toFloat(),
                loc.altitude.toFloat(),
                nowMs
            ).declination.toDouble()
        }
        val degrees = FieldToolsMath.normalizeCompassDegrees(orientation[0].toDouble(), declination) ?: return
        val accuracyDeg = when (lastMagAccuracy) {
            SensorManager.SENSOR_STATUS_ACCURACY_HIGH -> 5.0
            SensorManager.SENSOR_STATUS_ACCURACY_MEDIUM -> 15.0
            else -> 30.0
        }

        sampleTimeMs = nowMs
        candidate = FieldToolsMath.buildEnvelope(
            kind = "compass",
            value = degrees,
            method = "android-sensor-heading",
            details = FieldToolsMath.buildCompassDetails(accuracyDeg, declination),
            capturedAtIso = FieldToolsMath.formatIsoUtc(nowMs)
        )
        val refLabel = if (declination != null) "True" else "Magnetic"
        showValue(degrees, "$refLabel north · accuracy ±${String.format(Locale.US, "%.1f", accuracyDeg)}°. Record only when stable.")
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        if (sensor?.type == Sensor.TYPE_MAGNETIC_FIELD || sensor?.type == Sensor.TYPE_ROTATION_VECTOR) {
            lastMagAccuracy = accuracy
        }
    }

    override fun onLocationChanged(location: Location) {
        lastLocation = location
        if (!running || kind != "elevation") return

        val ageMs = if (location.elapsedRealtimeNanos > 0L) {
            (SystemClock.elapsedRealtimeNanos() - location.elapsedRealtimeNanos) / 1_000_000L
        } else {
            System.currentTimeMillis() - location.time
        }
        val verticalAcc = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && location.hasVerticalAccuracy()) {
            location.verticalAccuracyMeters.toDouble()
        } else {
            null
        }
        if (!FieldToolsMath.isValidElevationSample(location.altitude, verticalAcc, ageMs)) {
            return
        }
        val horizAcc = if (location.hasAccuracy()) location.accuracy.toDouble() else null
        val capturedMs = System.currentTimeMillis() - ageMs.coerceAtLeast(0L)
        sampleTimeMs = capturedMs
        candidate = FieldToolsMath.buildEnvelope(
            kind = "elevation",
            value = location.altitude,
            method = "android-location-altitude",
            details = FieldToolsMath.buildElevationDetails(verticalAcc!!, horizAcc),
            capturedAtIso = FieldToolsMath.formatIsoUtc(capturedMs)
        )
        showValue(
            location.altitude,
            "GPS elevation ±${String.format(Locale.US, "%.1f", verticalAcc)} m vertical accuracy. Not tree height or ground-relative height."
        )
    }

    override fun onProviderDisabled(provider: String) {
        if (running && kind == "elevation") {
            clearReading()
            statusView.text = "Location provider disabled. Enable GPS or cancel for manual entry."
        }
    }

    private fun currentDisplayRotation(): Int {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            display?.rotation ?: Surface.ROTATION_0
        } else {
            @Suppress("DEPRECATION")
            windowManager.defaultDisplay.rotation
        }
    }

    private fun showValue(value: Double, details: String) {
        val unitSuffix = if (kind == "level" || kind == "compass") "°" else "m"
        valueView.text = String.format(Locale.US, "%.3f %s", value, unitSuffix)
        statusView.text = details
    }

    private fun clearReading() {
        candidate = null
        rawDegrees = null
        sampleTimeMs = null
        if (::valueView.isInitialized) {
            valueView.text = "—"
        }
    }

    private fun resetPoints() {
        arSamples.clear()
        pendingMarkPoint.set(false)
        clearReading()
    }

    private fun stopArSession() {
        arSurfaceView?.onPause()
        runCatching { arSession?.pause() }
    }

    private fun stopCapture() {
        running = false
        sensorManager?.unregisterListener(this)
        locationManager?.removeUpdates(this)
        stopArSession()
        zeroDegrees = 0.0
        resetPoints()
    }

    private fun expireStaleReading() {
        if (kind == "measure" || candidate == null) return
        val t = sampleTimeMs ?: return
        val maxAge = if (kind == "elevation") FieldToolsMath.MAX_ELEVATION_AGE_MS else FieldToolsMath.MAX_SENSOR_AGE_MS
        if (!FieldToolsMath.isFresh(System.currentTimeMillis() - t, maxAge)) {
            clearReading()
            statusView.text = "Reading expired. Waiting for a fresh sample."
        }
    }

    override fun onPause() {
        super.onPause()
        if (running) {
            stopCapture()
            statusView.text = "Capture stopped in the background. Start again; unrecorded readings were cleared."
        } else {
            arSurfaceView?.onPause()
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(expireRunnable)
        stopCapture()
        runCatching { arSession?.close() }
        arSession = null
        if (activeRef?.get() === this) {
            activeRef = null
        }
        super.onDestroy()
    }

    private fun finishWithReading(reading: JSONObject?) {
        if (finished) return
        finished = true
        mainHandler.removeCallbacks(expireRunnable)
        stopCapture()
        if (reading != null) {
            setResult(Activity.RESULT_OK, Intent().putExtra(EXTRA_READING_JSON, reading.toString()))
        } else {
            setResult(Activity.RESULT_CANCELED)
        }
        finish()
    }

    private inner class ArBackgroundRenderer : GLSurfaceView.Renderer {
        private var textureId = -1
        private var program = 0
        private var positionAttrib = 0
        private var texCoordAttrib = 0
        private val quadCoords: FloatBuffer = ByteBuffer.allocateDirect(32)
            .order(ByteOrder.nativeOrder()).asFloatBuffer().apply {
                put(floatArrayOf(-1f, -1f, -1f, 1f, 1f, -1f, 1f, 1f))
                position(0)
            }
        private val transformedTexCoords: FloatBuffer = ByteBuffer.allocateDirect(32)
            .order(ByteOrder.nativeOrder()).asFloatBuffer()

        override fun onSurfaceCreated(gl: GL10?, config: EGLConfig?) {
            GLES20.glClearColor(0.06f, 0.12f, 0.17f, 1f)
            val textures = IntArray(1)
            GLES20.glGenTextures(1, textures, 0)
            textureId = textures[0]
            GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
            GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)

            val vs = compileShader(
                GLES20.GL_VERTEX_SHADER,
                "attribute vec4 a_Position; attribute vec2 a_TexCoord; varying vec2 v_TexCoord; void main() { gl_Position = a_Position; v_TexCoord = a_TexCoord; }"
            )
            val fs = compileShader(
                GLES20.GL_FRAGMENT_SHADER,
                "#extension GL_OES_EGL_image_external : require\nprecision mediump float; varying vec2 v_TexCoord; uniform samplerExternalOES sTexture; void main() { gl_FragColor = texture2D(sTexture, v_TexCoord); }"
            )
            program = GLES20.glCreateProgram().also {
                GLES20.glAttachShader(it, vs)
                GLES20.glAttachShader(it, fs)
                GLES20.glLinkProgram(it)
            }
            positionAttrib = GLES20.glGetAttribLocation(program, "a_Position")
            texCoordAttrib = GLES20.glGetAttribLocation(program, "a_TexCoord")
        }

        override fun onSurfaceChanged(gl: GL10?, width: Int, height: Int) {
            GLES20.glViewport(0, 0, width, height)
            arViewWidth = width
            arViewHeight = height
            arDisplayRotation = currentDisplayRotation()
            arSession?.setDisplayGeometry(arDisplayRotation, width, height)
        }

        override fun onDrawFrame(gl: GL10?) {
            GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
            val session = arSession ?: return
            if (!running) return
            try {
                session.setCameraTextureName(textureId)
                if (arViewWidth > 0 && arViewHeight > 0) {
                    session.setDisplayGeometry(currentDisplayRotation(), arViewWidth, arViewHeight)
                }
                val frame = session.update()
                if (frame.hasDisplayGeometryChanged()) {
                    frame.transformCoordinates2d(
                        Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
                        quadCoords,
                        Coordinates2d.TEXTURE_NORMALIZED,
                        transformedTexCoords
                    )
                } else if (transformedTexCoords.capacity() > 0 && transformedTexCoords.get(0) == 0f && transformedTexCoords.get(1) == 0f) {
                    frame.transformCoordinates2d(
                        Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
                        quadCoords,
                        Coordinates2d.TEXTURE_NORMALIZED,
                        transformedTexCoords
                    )
                }

                GLES20.glDisable(GLES20.GL_DEPTH_TEST)
                GLES20.glDepthMask(false)
                GLES20.glUseProgram(program)
                GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
                GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, textureId)
                quadCoords.position(0)
                transformedTexCoords.position(0)
                GLES20.glVertexAttribPointer(positionAttrib, 2, GLES20.GL_FLOAT, false, 0, quadCoords)
                GLES20.glVertexAttribPointer(texCoordAttrib, 2, GLES20.GL_FLOAT, false, 0, transformedTexCoords)
                GLES20.glEnableVertexAttribArray(positionAttrib)
                GLES20.glEnableVertexAttribArray(texCoordAttrib)
                GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
                GLES20.glDisableVertexAttribArray(positionAttrib)
                GLES20.glDisableVertexAttribArray(texCoordAttrib)
                GLES20.glDepthMask(true)
                GLES20.glEnable(GLES20.GL_DEPTH_TEST)

                val tracking = when (frame.camera.trackingState) {
                    TrackingState.TRACKING -> "normal"
                    TrackingState.PAUSED -> "limited"
                    TrackingState.STOPPED -> "unavailable"
                }
                if (tracking != lastArTracking) {
                    lastArTracking = tracking
                    mainHandler.post {
                        if (!running) return@post
                        if (tracking != "normal") {
                            resetPoints()
                            statusView.text = "Tracking $tracking. Any unrecorded pair was cleared."
                        } else if (arSamples.isEmpty()) {
                            statusView.text = "Tracking normal. Aim at the first endpoint."
                        }
                    }
                }

                if (pendingMarkPoint.compareAndSet(true, false)) {
                    if (tracking != "normal" || arViewWidth <= 0 || arViewHeight <= 0) {
                        mainHandler.post {
                            resetPoints()
                            statusView.text = "Tracking is limited or stale. Scan the surface and start the pair again."
                        }
                        return
                    }
                    val hits = frame.hitTest(arViewWidth / 2f, arViewHeight / 2f)
                    val planeHit = hits.firstOrNull {
                        val t = it.trackable
                        t is Plane && t.isPoseInPolygon(it.hitPose)
                    }
                    val estHit = planeHit ?: hits.firstOrNull {
                        val t = it.trackable
                        t is Point || t is InstantPlacementPoint
                    }
                    val chosen = estHit
                    val surfaceLabel = if (planeHit != null) "detected-plane" else "estimated-plane"
                    if (chosen == null) {
                        mainHandler.post {
                            statusView.text = "No usable surface under the crosshair. Move and scan the surface."
                        }
                        return
                    }
                    val pose = chosen.hitPose
                    val pt = floatArrayOf(pose.tx(), pose.ty(), pose.tz())
                    if (!pt[0].isFinite() || !pt[1].isFinite() || !pt[2].isFinite()) return
                    val ep = ArEndpoint(pt[0], pt[1], pt[2], FieldToolsMath.formatIsoUtc(), surfaceLabel)
                    mainHandler.post {
                        if (!running) return@post
                        if (arSamples.size == 2) resetPoints()
                        arSamples.add(pt to ep)
                        if (arSamples.size == 1) {
                            statusView.text = "First point marked. Aim at the second endpoint and mark it."
                            return@post
                        }
                        val metres = FieldToolsMath.computeArDistanceMetres(
                            arSamples[0].first,
                            arSamples[1].first,
                            purpose
                        )
                        if (metres == null) {
                            resetPoints()
                            statusView.text = if (purpose == "height") {
                                "Mark ground first, then a higher point (0.01–50 m)."
                            } else {
                                "Distance must be 0.01–50 m. Mark the pair again."
                            }
                            return@post
                        }
                        candidate = FieldToolsMath.buildEnvelope(
                            kind = "measure",
                            value = metres,
                            method = "arcore-raycast",
                            details = FieldToolsMath.buildMeasureDetails(
                                sessionId = arSessionId,
                                endpoints = arSamples.map { it.second },
                                purpose = purpose
                            )
                        )
                        showValue(
                            metres,
                            "AR estimate. Record to use this pair, or Reset to retake. Plane tracking does not certify its accuracy."
                        )
                    }
                }
            } catch (_: Throwable) {
                // Keep render thread resilient if AR session pauses concurrently.
            }
        }

        private fun compileShader(type: Int, source: String): Int {
            val shader = GLES20.glCreateShader(type)
            GLES20.glShaderSource(shader, source)
            GLES20.glCompileShader(shader)
            return shader
        }
    }
}
