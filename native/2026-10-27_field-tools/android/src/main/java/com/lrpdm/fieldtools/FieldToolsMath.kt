package com.lrpdm.fieldtools

import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import kotlin.math.asin
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal data class ArEndpoint(
    val x: Float,
    val y: Float,
    val z: Float,
    val capturedAtIso: String,
    val surface: String
)

internal object FieldToolsMath {
    const val MAX_ELEVATION_AGE_MS = 15_000L
    const val MAX_SENSOR_AGE_MS = 2_000L
    const val MIN_AR_DISTANCE_M = 0.01
    const val MAX_AR_DISTANCE_M = 50.0
    const val STILLNESS_THRESHOLD_MPS2 = 0.49 // ~0.05 g

    private val SUPPORTED_KINDS = setOf("measure", "level", "compass", "elevation")

    fun isSupportedKind(kind: String?): Boolean = kind != null && SUPPORTED_KINDS.contains(kind)

    fun formatIsoUtc(epochMs: Long = System.currentTimeMillis()): String {
        val fmt = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
        fmt.timeZone = TimeZone.getTimeZone("UTC")
        return fmt.format(Date(epochMs))
    }

    /**
     * Computes inclination angle in degrees in [-90, 90] from a gravity vector.
     * Normalizes (gx, gy, gz) so both m/s^2 (Android TYPE_GRAVITY) and unit-g vectors work identically.
     * For Android sensor coordinates (portrait: +Y toward top, +X toward right, +Z toward user):
     * - longEdge = true: +90 deg when top edge points straight up (+Y = +g)
     * - longEdge = false: +90 deg when right edge points down (-X = +g)
     */
    fun computeInclinationDeg(gx: Double, gy: Double, gz: Double, longEdge: Boolean): Double? {
        if (!gx.isFinite() || !gy.isFinite() || !gz.isFinite()) return null
        val mag = sqrt(gx * gx + gy * gy + gz * gz)
        if (!mag.isFinite() || mag < 1e-6) return null
        val component = if (longEdge) gy / mag else -gx / mag
        val clamped = max(-1.0, min(1.0, component))
        val degrees = Math.toDegrees(asin(clamped))
        return if (degrees.isFinite()) degrees else null
    }

    /**
     * Converts azimuth radians (clockwise from magnetic north) + optional magnetic declination
     * into canonical compass degrees in [0, 360).
     */
    fun normalizeCompassDegrees(azimuthRad: Double, declinationDeg: Double? = null): Double? {
        if (!azimuthRad.isFinite()) return null
        if (declinationDeg != null && !declinationDeg.isFinite()) return null
        val rawDeg = Math.toDegrees(azimuthRad) + (declinationDeg ?: 0.0)
        var normalized = ((rawDeg % 360.0) + 360.0) % 360.0
        if (normalized >= 360.0 || normalized == -0.0) {
            normalized = 0.0
        }
        return if (normalized.isFinite() && normalized >= 0.0 && normalized < 360.0) normalized else null
    }

    fun isStill(ax: Double, ay: Double, az: Double): Boolean {
        if (!ax.isFinite() || !ay.isFinite() || !az.isFinite()) return false
        return hypot(hypot(ax, ay), az) < STILLNESS_THRESHOLD_MPS2
    }

    fun isFresh(ageMs: Long, maxAgeMs: Long): Boolean = ageMs in 0L..maxAgeMs

    fun isValidElevationSample(
        altitudeM: Double,
        verticalAccuracyM: Double?,
        ageMs: Long,
        maxAgeMs: Long = MAX_ELEVATION_AGE_MS
    ): Boolean {
        if (!altitudeM.isFinite() || altitudeM < -1500.0 || altitudeM > 30000.0) return false
        if (verticalAccuracyM == null || !verticalAccuracyM.isFinite() || verticalAccuracyM < 0.0) return false
        return isFresh(ageMs, maxAgeMs)
    }

    fun computeArDistanceMetres(
        p1: FloatArray,
        p2: FloatArray,
        purpose: String?
    ): Double? {
        if (p1.size < 3 || p2.size < 3) return null
        val dx = (p2[0] - p1[0]).toDouble()
        val dy = (p2[1] - p1[1]).toDouble()
        val dz = (p2[2] - p1[2]).toDouble()
        if (!dx.isFinite() || !dy.isFinite() || !dz.isFinite()) return null
        val metres = if (purpose == "height") dy else sqrt(dx * dx + dy * dy + dz * dz)
        if (!metres.isFinite()) return null
        return if (metres in MIN_AR_DISTANCE_M..MAX_AR_DISTANCE_M) metres else null
    }

    fun buildEnvelope(
        kind: String,
        value: Double,
        method: String,
        details: JSONObject,
        capturedAtIso: String = formatIsoUtc(),
        id: String = UUID.randomUUID().toString()
    ): JSONObject {
        val unit = if (kind == "level" || kind == "compass") "deg" else "m"
        return JSONObject().apply {
            put("schemaVersion", 1)
            put("id", id)
            put("kind", kind)
            put("value", value)
            put("unit", unit)
            put("capturedAt", capturedAtIso)
            put("method", method)
            put("estimated", true)
            put("details", details)
        }
    }

    fun buildLevelDetails(
        longEdge: Boolean,
        rawDegrees: Double,
        referenceZeroDeg: Double
    ): JSONObject = JSONObject().apply {
        put("axis", if (longEdge) "long-edge" else "short-edge")
        put("reference", if (referenceZeroDeg == 0.0) "gravity" else "relative-zero")
        put("rawDegrees", rawDegrees)
        put("referenceZeroDeg", referenceZeroDeg)
    }

    fun buildCompassDetails(
        headingAccuracyDeg: Double,
        declinationDeg: Double?
    ): JSONObject = JSONObject().apply {
        put("reference", if (declinationDeg != null) "true" else "magnetic")
        put("headingAccuracyDeg", headingAccuracyDeg)
        put("deviceAxis", "screen-top")
        if (declinationDeg != null && declinationDeg.isFinite()) {
            put("declinationDeg", declinationDeg)
        }
    }

    fun buildElevationDetails(
        verticalAccuracyM: Double,
        horizontalAccuracyM: Double?,
        reference: String = "wgs84-ellipsoid"
    ): JSONObject = JSONObject().apply {
        put("verticalAccuracyM", verticalAccuracyM)
        if (horizontalAccuracyM != null && horizontalAccuracyM.isFinite() && horizontalAccuracyM >= 0.0) {
            put("horizontalAccuracyM", horizontalAccuracyM)
        }
        put("reference", reference)
    }

    fun buildMeasureDetails(
        sessionId: String,
        endpoints: List<ArEndpoint>,
        purpose: String?
    ): JSONObject {
        val arr = JSONArray()
        for (ep in endpoints) {
            arr.put(JSONObject().apply {
                put("x", ep.x.toDouble())
                put("y", ep.y.toDouble())
                put("z", ep.z.toDouble())
                put("capturedAt", ep.capturedAtIso)
                put("surface", ep.surface)
            })
        }
        return JSONObject().apply {
            put("sessionId", sessionId)
            put("endpoints", arr)
            put("dimension", if (purpose == "height") "vertical" else "straight-line")
            put("purpose", purpose ?: "distance")
            put("tracking", "normal")
            put("circumferenceMeasured", false)
        }
    }
}
