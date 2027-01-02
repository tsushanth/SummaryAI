package com.kreativekoala.summaryai.ui.recordings.share

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class WrapToLinesTest {
    // Fake width: one unit per character.
    private val measure: (String) -> Float = { it.length.toFloat() }

    @Test
    fun emptyTextYieldsOneEmptyLine() {
        assertEquals(listOf(""), ShareExporter.wrapToLines("", 10f, measure))
    }

    @Test
    fun wrapsNormalWordsWithinMaxWidth() {
        val lines = ShareExporter.wrapToLines("the quick brown fox jumps over the lazy dog", 10f, measure)
        assertEquals(listOf("the quick", "brown fox", "jumps over", "the lazy", "dog"), lines)
        lines.forEach { assertTrue(it, measure(it) <= 10f) }
    }

    @Test
    fun splitsOverlongWordByCharacter() {
        val lines = ShareExporter.wrapToLines("hi abcdefghijklmnop end", 5f, measure)
        assertEquals(listOf("hi", "abcde", "fghij", "klmno", "p end"), lines)
        lines.forEach { assertTrue(it, measure(it) <= 5f) }
    }
}
