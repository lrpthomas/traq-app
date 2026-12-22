package com.lrpdm.fieldtools

import android.app.Activity
import android.content.Intent
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject

@CapacitorPlugin(name = "LRPFieldTools")
class LRPFieldToolsPlugin : Plugin() {

    private var activeCall: PluginCall? = null

    @PluginMethod
    fun capture(call: PluginCall) {
        val kind = call.getString("kind") ?: ""
        if (!FieldToolsMath.isSupportedKind(kind)) {
            call.reject("Unsupported native field tool.")
            return
        }
        val purpose = call.getString("purpose")

        activity?.runOnUiThread {
            if (activeCall != null || FieldToolCaptureActivity.hasActiveInstance()) {
                call.reject("Close the current native dialog first.")
                return@runOnUiThread
            }
            activeCall = call
            val intent = Intent(context, FieldToolCaptureActivity::class.java).apply {
                putExtra(FieldToolCaptureActivity.EXTRA_KIND, kind)
                if (purpose != null) {
                    putExtra(FieldToolCaptureActivity.EXTRA_PURPOSE, purpose)
                }
            }
            startActivityForResult(call, intent, "handleCaptureResult")
        } ?: call.reject("App view unavailable.")
    }

    @ActivityCallback
    fun handleCaptureResult(call: PluginCall?, result: ActivityResult) {
        activeCall = null
        if (call == null) return
        val readingJson = if (result.resultCode == Activity.RESULT_OK) {
            result.data?.getStringExtra(FieldToolCaptureActivity.EXTRA_READING_JSON)
        } else {
            null
        }
        val response = JSObject()
        if (readingJson != null) {
            try {
                response.put("reading", JSObject(readingJson))
            } catch (_: Exception) {
                response.put("reading", JSONObject.NULL)
            }
        } else {
            response.put("reading", JSONObject.NULL)
        }
        call.resolve(response)
    }

    @PluginMethod
    fun cancelCapture(call: PluginCall) {
        activity?.runOnUiThread {
            FieldToolCaptureActivity.cancelActive()
            call.resolve()
        } ?: call.resolve()
    }
}
