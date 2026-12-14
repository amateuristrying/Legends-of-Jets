package com.amateuristrying.legends

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.opengl.GLSurfaceView
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.PixelCopy
import android.view.ViewGroup
import androidx.test.core.app.ActivityScenario
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.Espresso.pressBack
import androidx.test.espresso.ViewAssertion
import androidx.test.espresso.action.ViewActions.click
import androidx.test.espresso.assertion.ViewAssertions.matches
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.matcher.ViewMatchers.withContentDescription
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.hamcrest.CoreMatchers.startsWith
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

@RunWith(AndroidJUnit4::class)
class FlightDeckTest {
    private fun control(label: String) = onView(withContentDescription(label))
    private fun fly() = onView(withContentDescription(startsWith("FLY ")))
        .check(primaryFill).perform(click())

    // A dark text label without its light background can still pass isDisplayed().
    private val primaryFill = ViewAssertion { view, missing ->
        if (missing != null) throw missing
        val control = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(control))
        val pixel = control.getPixel(view.width / 2, view.height / 6)
        assertTrue("Primary control lost its background", Color.alpha(pixel) > 240 &&
            Color.red(pixel) > 200 && Color.green(pixel) > 140)
    }

    @Test fun hangarToFlightAndBack() {
        ActivityScenario.launch(MainActivity::class.java).use { activity ->
            control("Next jet").perform(click())
            control("Previous jet").perform(click())
            control("Skyline Sprint").perform(click())
            assertRendered(activity)
            fly()
            control("BOOST").check(matches(isDisplayed())).check(primaryFill)
            control("BRAKE").check(matches(isDisplayed()))
            assertRendered(activity)
            control("Pause").perform(click())
            control("RESUME").perform(click())
            pressBack()
            control("Hangar").perform(click())
            control("Sky Duel").perform(click())
            fly()
            control("PULSE").check(matches(isDisplayed()))
        }
    }

    // Read the actual GL surface. Visible controls alone can mask a black 3D scene.
    private fun assertRendered(activity: ActivityScenario<MainActivity>) {
        val frame = Bitmap.createBitmap(32, 16, Bitmap.Config.ARGB_8888)
        val handler = Handler(Looper.getMainLooper())
        val deadline = SystemClock.elapsedRealtime() + 15_000
        while (SystemClock.elapsedRealtime() < deadline) {
            val done = CountDownLatch(1)
            var copied = false
            activity.onActivity { host ->
                val root = host.findViewById<ViewGroup>(android.R.id.content)
                val deck = root.getChildAt(0) as FlightDeck
                val scene = (0 until deck.childCount).map(deck::getChildAt)
                    .filterIsInstance<GLSurfaceView>().single()
                if (scene.holder.surface.isValid) {
                    PixelCopy.request(scene, frame, { result ->
                        copied = result == PixelCopy.SUCCESS
                        done.countDown()
                    }, handler)
                } else done.countDown()
            }
            assertTrue("GL readback timed out", done.await(5, TimeUnit.SECONDS))
            if (copied) {
                val colors = IntArray(frame.width * frame.height)
                frame.getPixels(colors, 0, frame.width, 0, 0, frame.width, frame.height)
                if (colors.distinct().size > 12) return
            }
            SystemClock.sleep(100)
        }
        throw AssertionError("The renderer produced no visible scene")
    }
}
