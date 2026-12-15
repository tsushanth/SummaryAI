package com.kreativekoala.summaryai.ui.recordings

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TranscriptAutoScrollTest {
    @Test
    fun noScrollWhenNothingIsPlaying() {
        assertNull(transcriptAutoScrollTarget(-1, following = true, firstVisibleIndex = 0, lastFullyVisibleIndex = 5))
    }

    @Test
    fun noScrollWhenFollowingIsPaused() {
        assertNull(transcriptAutoScrollTarget(20, following = false, firstVisibleIndex = 0, lastFullyVisibleIndex = 5))
    }

    @Test
    fun noScrollWhenActiveSegmentIsFullyVisible() {
        assertNull(transcriptAutoScrollTarget(3, following = true, firstVisibleIndex = 0, lastFullyVisibleIndex = 5))
        assertNull(transcriptAutoScrollTarget(5, following = true, firstVisibleIndex = 0, lastFullyVisibleIndex = 5))
    }

    @Test
    fun scrollsWithContextAboveWhenActiveIsBelowView() {
        assertEquals(5, transcriptAutoScrollTarget(6, following = true, firstVisibleIndex = 0, lastFullyVisibleIndex = 5))
    }

    @Test
    fun scrollsWhenActiveIsAboveView() {
        assertEquals(1, transcriptAutoScrollTarget(2, following = true, firstVisibleIndex = 10, lastFullyVisibleIndex = 15))
    }

    @Test
    fun targetNeverNegative() {
        assertEquals(0, transcriptAutoScrollTarget(0, following = true, firstVisibleIndex = 4, lastFullyVisibleIndex = 9))
    }

    @Test
    fun scrollsWhenNoItemIsLaidOutYet() {
        assertEquals(7, transcriptAutoScrollTarget(8, following = true, firstVisibleIndex = 0, lastFullyVisibleIndex = -1))
    }
}
