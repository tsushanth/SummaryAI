package com.kreativekoala.summaryai.ui.recordings

import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.RecordingStatus
import org.junit.Assert.assertEquals
import org.junit.Test

/** "Nothing here" and "couldn't load" are different messages; the empty list must pick the right one. */
class RecordingsEmptyKindTest {
    private val empty = RecordingsListUiState()

    @Test fun noRecordingsAtAllShowsTheStartRecordingState() {
        assertEquals(RecordingsEmptyKind.NO_RECORDINGS, empty.emptyKind)
    }

    @Test fun aFailedFirstLoadIsNotNoRecordings() {
        assertEquals(RecordingsEmptyKind.LOAD_FAILED, empty.copy(loadFailed = true).emptyKind)
    }

    @Test fun aFailedLoadOnAnotherTabStillSaysCouldNotLoad() {
        assertEquals(RecordingsEmptyKind.LOAD_FAILED, empty.copy(loadFailed = true, selectedTab = RecordingsTab.FAVORITES).emptyKind)
    }

    @Test fun whileLoadingTheSkeletonShows() {
        assertEquals(RecordingsEmptyKind.LOADING, empty.copy(isLoading = true, loadFailed = true).emptyKind)
    }

    @Test fun aFilterThatMatchesNothingSaysSo() {
        assertEquals(RecordingsEmptyKind.FILTERED_EMPTY, empty.copy(selectedTab = RecordingsTab.IMPORTED).emptyKind)
        assertEquals(RecordingsEmptyKind.FILTERED_EMPTY, empty.copy(selectedTag = "sales").emptyKind)
    }

    @Test fun aListWithRecordingsIsNotEmpty() {
        val rec = recordingStub()
        val state = empty.copy(allRecordings = listOf(rec), filteredRecordings = listOf(rec), loadFailed = true)
        assertEquals(RecordingsEmptyKind.NOT_EMPTY, state.emptyKind)
    }

    @Test fun loadedRecordingsHiddenByTheTabAreFilteredNotFailed() {
        val state = empty.copy(allRecordings = listOf(recordingStub()), filteredRecordings = emptyList(), selectedTab = RecordingsTab.FAVORITES)
        assertEquals(RecordingsEmptyKind.FILTERED_EMPTY, state.emptyKind)
    }

    private fun recordingStub() = Recording(
        id = "r1", title = "Standup", durationSeconds = 60, status = RecordingStatus.COMPLETED,
        audioUrl = null, createdAt = "2026-12-29T10:00:00Z"
    )
}
