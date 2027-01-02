package com.kreativekoala.summaryai.ui.search

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** "No results" is only said when a search really ran; offline it must say the search failed. */
class SearchCouldNotRunTest {
    @Test fun offlineWithNothingLoadedIsAFailureNotNoResults() {
        assertTrue(searchCouldNotRun(resultsEmpty = true, localLoadFailed = true, serverSearched = true, serverFailed = true))
    }

    @Test fun aOneLetterQueryWithNoLocalListIsAFailure() {
        assertTrue(searchCouldNotRun(resultsEmpty = true, localLoadFailed = true, serverSearched = false, serverFailed = false))
    }

    @Test fun theServerAnsweringNothingIsARealNoResults() {
        assertFalse(searchCouldNotRun(resultsEmpty = true, localLoadFailed = true, serverSearched = true, serverFailed = false))
    }

    @Test fun aLoadedListThatMatchesNothingIsARealNoResults() {
        assertFalse(searchCouldNotRun(resultsEmpty = true, localLoadFailed = false, serverSearched = true, serverFailed = true))
    }

    @Test fun resultsAreNeverAFailure() {
        assertFalse(searchCouldNotRun(resultsEmpty = false, localLoadFailed = true, serverSearched = true, serverFailed = true))
    }
}
