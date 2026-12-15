package com.lrpdm.fieldtools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FieldToolsMathTest {

    @Test
    fun inclinationHandlesFlatUprightAndNonUnitGravityVectors() {
        val flat = FieldToolsMath.computeInclinationDeg(0.0, 0.0, 9.81, longEdge = true)
        assertNotNull(flat)
        assertEquals(0.0, flat!!, 1e-6)

        val upright = FieldToolsMath.computeInclinationDeg(0.0, 9.81, 0.0, longEdge = true)
        assertNotNull(upright)
        assertEquals(90.0, upright!!, 1e-6)

        val shortTilted = FieldToolsMath.computeInclinationDeg(-9.81, 0.0, 0.0, longEdge = false)
        assertNotNull(shortTilted)
        assertEquals(90.0, shortTilted!!, 1e-6)

        assertNull(FieldToolsMath.computeInclinationDeg(0.0, 0.0, 0.0, longEdge = true))
        assertNull(FieldToolsMath.computeInclinationDeg(Double.NaN, 0.0, 9.81, longEdge = true))
    }

    @Test
    fun compassHeadingNormalizesWraparoundAndDeclination() {
        val north = FieldToolsMath.normalizeCompassDegrees(0.0, declinationDeg = null)
        assertEquals(0.0, north!!, 1e-6)

        val westWithDecl = FieldToolsMath.normalizeCompassDegrees(-Math.PI / 2.0, declinationDeg = -10.0)
        assertEquals(260.0, westWithDecl!!, 1e-6)

        val wrap360 = FieldToolsMath.normalizeCompassDegrees(Math.toRadians(355.0), declinationDeg = 5.0)
        assertEquals(0.0, wrap360!!, 1e-6)

        assertNull(FieldToolsMath.normalizeCompassDegrees(Double.NaN, 0.0))
        assertNull(FieldToolsMath.normalizeCompassDegrees(0.0, Double.POSITIVE_INFINITY))
    }

    @Test
    fun elevationFreshnessAndVerticalAccuracyAreEnforced() {
        assertTrue(FieldToolsMath.isValidElevationSample(125.4, 4.5, ageMs = 0L))
        assertTrue(FieldToolsMath.isValidElevationSample(-15.0, 0.0, ageMs = 15_000L))
        assertFalse(FieldToolsMath.isValidElevationSample(125.4, -1.0, ageMs = 1_000L))
        assertFalse(FieldToolsMath.isValidElevationSample(125.4, null, ageMs = 1_000L))
        assertFalse(FieldToolsMath.isValidElevationSample(125.4, 3.0, ageMs = 15_001L))
        assertFalse(FieldToolsMath.isValidElevationSample(125.4, 3.0, ageMs = -1L))
        assertFalse(FieldToolsMath.isValidElevationSample(Double.NaN, 3.0, ageMs = 500L))
    }

    @Test
    fun arDistanceComputesVerticalHeightAndEuclideanBounds() {
        val p1 = floatArrayOf(1.0f, 0.0f, -2.0f)
        val p2 = floatArrayOf(1.0f, 2.5f, -2.0f)
        val height = FieldToolsMath.computeArDistanceMetres(p1, p2, purpose = "height")
        assertNotNull(height)
        assertEquals(2.5, height!!, 1e-6)

        // Downward height is rejected for vertical height
        assertNull(FieldToolsMath.computeArDistanceMetres(p2, p1, purpose = "height"))

        // 3D Euclidean distance
        val a = floatArrayOf(0f, 0f, 0f)
        val b = floatArrayOf(3f, 4f, 0f)
        val dist = FieldToolsMath.computeArDistanceMetres(a, b, purpose = "distance")
        assertNotNull(dist)
        assertEquals(5.0, dist!!, 1e-6)

        // Too short (< 0.01 m) or too far (> 50 m) rejected
        assertNull(FieldToolsMath.computeArDistanceMetres(a, floatArrayOf(0.005f, 0f, 0f), purpose = "distance"))
        assertNull(FieldToolsMath.computeArDistanceMetres(a, floatArrayOf(50.1f, 0f, 0f), purpose = "distance"))
    }

    @Test
    fun envelopeMatchesCanonicalFieldReadingSchema() {
        val details = FieldToolsMath.buildCompassDetails(headingAccuracyDeg = 5.0, declinationDeg = -11.5)
        val env = FieldToolsMath.buildEnvelope("compass", 180.0, "android-sensor-heading", details)
        assertEquals(1, env.getInt("schemaVersion"))
        assertEquals("compass", env.getString("kind"))
        assertEquals("deg", env.getString("unit"))
        assertEquals("android-sensor-heading", env.getString("method"))
        assertTrue(env.getBoolean("estimated"))
        assertEquals("true", env.getJSONObject("details").getString("reference"))
        assertEquals("screen-top", env.getJSONObject("details").getString("deviceAxis"))
    }
}
