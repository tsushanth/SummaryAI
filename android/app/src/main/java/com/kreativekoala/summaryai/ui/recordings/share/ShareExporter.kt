package com.kreativekoala.summaryai.ui.recordings.share

import com.kreativekoala.summaryai.R
import com.kreativekoala.summaryai.util.LocaleDates
import com.kreativekoala.summaryai.util.ServerText
import com.kreativekoala.summaryai.util.ServerTime
import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.net.Uri
import androidx.core.content.FileProvider
import com.kreativekoala.summaryai.domain.model.Recording
import com.kreativekoala.summaryai.domain.model.Summary
import com.kreativekoala.summaryai.domain.model.Transcript
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.TimeUnit
import java.util.Locale

/**
 * Builds shareable artifacts (text, PDF, downloaded audio) for a recording and
 * hands them off to the OS share sheet via [Intent.ACTION_SEND]. Mirrors the
 * iOS ShareExportView behaviour so the two platforms produce equivalent output.
 */
object ShareExporter {

    private const val FILE_PROVIDER_SUFFIX = ".fileprovider"
    private const val SHARED_DIR = "shared"

    enum class ExportType {
        SUMMARY_PDF, SUMMARY_TEXT,
        TRANSCRIPT_PDF, TRANSCRIPT_TEXT,
        LIVE_TRANSCRIPT_PDF, LIVE_TRANSCRIPT_TEXT,
        AUDIO,
    }

    suspend fun share(
        context: Context,
        type: ExportType,
        recording: Recording,
        summary: Summary?,
        transcript: Transcript?,
        liveTranscript: com.kreativekoala.summaryai.data.api.models.StitchedLiveTranscriptResponse? = null,
    ): Result<Unit> {
        val startMs = android.os.SystemClock.elapsedRealtime()
        val result = shareNow(context, type, recording, summary, transcript, liveTranscript)
        // feedback/Trail.kt: the export kind and a code, never the message (localized) or any of the content.
        val error = result.exceptionOrNull()
        com.kreativekoala.summaryai.feedback.Trail.end(
            com.kreativekoala.summaryai.feedback.Trail.EXPORT,
            android.os.SystemClock.elapsedRealtime() - startMs,
            error,
            error?.let { if (it is IllegalStateException) "${type.name.lowercase()}:not_ready" else com.kreativekoala.summaryai.feedback.Trail.code(type.name.lowercase(), it) },
        )
        return result
    }

    private suspend fun shareNow(
        context: Context,
        type: ExportType,
        recording: Recording,
        summary: Summary?,
        transcript: Transcript?,
        liveTranscript: com.kreativekoala.summaryai.data.api.models.StitchedLiveTranscriptResponse?,
    ): Result<Unit> = runCatching {
        // Text building and PDF layout run off the main thread (withContext below);
        // shareText / shareFile (startActivity) stay on the caller's (main) thread.
        when (type) {
            ExportType.SUMMARY_TEXT -> {
                val text = withContext(Dispatchers.Default) { summary?.let { summaryMarkdown(context, recording, it, transcript?.speakerNames) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_summary_not_ready))
                shareText(context, text)
            }
            ExportType.SUMMARY_PDF -> {
                val text = withContext(Dispatchers.Default) { summary?.let { summaryMarkdown(context, recording, it, transcript?.speakerNames) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_summary_not_ready))
                val file = writePdf(context, context.getString(R.string.share_export_title_summary, safeTitle(context, recording.title)), text)
                shareFile(context, file, "application/pdf")
            }
            ExportType.TRANSCRIPT_TEXT -> {
                val text = withContext(Dispatchers.Default) { transcript?.let { transcriptMarkdown(context, recording, it) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_transcript_not_ready))
                shareText(context, text)
            }
            ExportType.TRANSCRIPT_PDF -> {
                val text = withContext(Dispatchers.Default) { transcript?.let { transcriptMarkdown(context, recording, it) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_transcript_not_ready))
                val file = writePdf(context, context.getString(R.string.share_export_title_transcript, safeTitle(context, recording.title)), text)
                shareFile(context, file, "application/pdf")
            }
            ExportType.LIVE_TRANSCRIPT_TEXT -> {
                val text = withContext(Dispatchers.Default) { liveTranscript?.let { liveTranscriptMarkdown(context, recording, it) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_live_not_ready))
                shareText(context, text)
            }
            ExportType.LIVE_TRANSCRIPT_PDF -> {
                val text = withContext(Dispatchers.Default) { liveTranscript?.let { liveTranscriptMarkdown(context, recording, it) } }
                    ?: throw IllegalStateException(context.getString(R.string.share_error_live_not_ready))
                val file = writePdf(context, context.getString(R.string.share_export_title_live_transcript, safeTitle(context, recording.title)), text)
                shareFile(context, file, "application/pdf")
            }
            ExportType.AUDIO -> {
                val url = recording.audioUrl
                    ?: throw IllegalStateException(context.getString(R.string.share_error_no_audio))
                val file = downloadAudio(context, recording.title, url)
                shareFile(context, file, "audio/*")
            }
        }
    }

    private fun liveTranscriptMarkdown(
        context: Context,
        recording: Recording,
        stitched: com.kreativekoala.summaryai.data.api.models.StitchedLiveTranscriptResponse,
    ): String = buildString {
        appendLine("# " + context.getString(R.string.share_export_title_live_transcript, recording.title)).appendLine()
        appendLine("_" + context.getString(R.string.share_export_live_caption, stitched.wordCount, stitched.speakerCount) + "_").appendLine()
        stitched.segments.forEach { seg ->
            val mins = (seg.startTime / 60).toInt()
            val secs = (seg.startTime % 60).toInt()
            val ts = String.format("%02d:%02d", mins, secs)
            appendLine("[$ts] ${ServerText.speakerLabel(context, seg.speakerLabel)}: ${seg.text}").appendLine()
        }
    }

    // ----- Content generators (markdown-compatible plain text) -----

    /**
     * When the meeting happened, as locale-aware date and time text. A [createdAt] that is not a server timestamp
     * is returned as is, so an unexpected backend format still shows something instead of failing the export.
     */
    internal fun exportDateText(createdAt: String, locale: Locale = Locale.getDefault()): String =
        ServerTime.date(createdAt)?.let { LocaleDates.format(it, "yMMMdjm", "MMM d, yyyy, h:mm a", locale) } ?: createdAt.trim()

    /** The italic date and duration line shown under an export's title. */
    private fun metadataLine(context: Context, recording: Recording): String {
        val date = exportDateText(recording.createdAt)
        val text = if (date.isEmpty()) recording.formattedDuration
            else context.getString(R.string.share_export_meta, date, recording.formattedDuration)
        return "_${text}_"
    }

    private fun summaryMarkdown(context: Context, recording: Recording, summary: Summary, names: Map<String, String>?): String = buildString {
        appendLine("# ${recording.title}").appendLine()
        appendLine(metadataLine(context, recording)).appendLine()
        appendLine("## " + context.getString(R.string.share_export_heading_summary)).appendLine(summary.shortSummary.applyingSpeakerNames(names))
        summary.detailedSummary?.takeIf { it.isNotBlank() }?.let {
            appendLine().appendLine(it.applyingSpeakerNames(names))
        }
        if (summary.hasKeyPoints) {
            appendLine().appendLine("## " + context.getString(R.string.share_export_heading_key_points))
            summary.keyPoints.forEach { appendLine("• ${it.applyingSpeakerNames(names)}") }
        }
        if (summary.hasActionItems) {
            appendLine().appendLine("## " + context.getString(R.string.share_export_heading_action_items))
            summary.actionItems.forEach { appendLine("• ${it.applyingSpeakerNames(names)}") }
        }
        if (summary.hasTopics) {
            appendLine().appendLine("## " + context.getString(R.string.share_export_heading_topics))
            appendLine(summary.topics.joinToString(", "))
        }
    }

    private fun transcriptMarkdown(context: Context, recording: Recording, transcript: Transcript): String = buildString {
        val names = transcript.speakerNames
        appendLine("# " + context.getString(R.string.share_export_title_transcript, recording.title)).appendLine()
        appendLine(metadataLine(context, recording)).appendLine()
        transcript.segments.forEach { seg ->
            val speaker = speakerDisplayLabel(seg.speaker, seg.speakerIndex, names)?.let { ServerText.speakerLabel(context, it) }
                ?: context.getString(R.string.share_export_speaker)
            appendLine("[${seg.formattedStartTime}] $speaker: ${seg.text}").appendLine()
        }
    }

    // ----- PDF rendering with pagination -----

    private suspend fun writePdf(context: Context, title: String, body: String): File {
        val document = withContext(Dispatchers.Default) { layoutPdf(context, title, body) }
        try {
            return withContext(Dispatchers.IO) {
                val outFile = sharedFile(context, "${safeTitle(context, title)}.pdf")
                FileOutputStream(outFile).use { document.writeTo(it) }
                outFile
            }
        } finally {
            document.close()
        }
    }

    private fun layoutPdf(context: Context, title: String, body: String): PdfDocument {
        val document = PdfDocument()
        val pageWidth = 612
        val pageHeight = 792
        val margin = 50
        val pageHeaderPaint = Paint().apply {
            color = 0xFF000000.toInt(); textSize = 22f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); isAntiAlias = true
        }
        val h1Paint = Paint().apply {
            color = 0xFF000000.toInt(); textSize = 20f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); isAntiAlias = true
        }
        val h2Paint = Paint().apply {
            color = 0xFF000000.toInt(); textSize = 16f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); isAntiAlias = true
        }
        val h3Paint = Paint().apply {
            color = 0xFF000000.toInt(); textSize = 13f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD); isAntiAlias = true
        }
        val bodyPaint = Paint().apply {
            color = 0xFF000000.toInt(); textSize = 12f
            typeface = Typeface.DEFAULT; isAntiAlias = true
        }

        val contentTop = (margin + 22 + 18).toFloat()
        val contentBottom = (pageHeight - margin).toFloat()
        val maxWidth = (pageWidth - 2 * margin).toFloat()

        // Typed lines (each visual line carries its own paint + top gap).
        data class TypedLine(val text: String, val paint: Paint, val topGap: Float)
        val lines = mutableListOf<TypedLine>()
        var skippedFirstH1 = false
        for (raw in body.split('\n')) {
            val trimmed = raw.trim()
            val paint: Paint
            val stripped: String
            var topGap = 0f
            when {
                trimmed.startsWith("### ") -> { paint = h3Paint; stripped = trimmed.removePrefix("### "); topGap = 6f }
                trimmed.startsWith("## ")  -> { paint = h2Paint; stripped = trimmed.removePrefix("## ");  topGap = 10f }
                trimmed.startsWith("# ")   -> {
                    if (!skippedFirstH1) { skippedFirstH1 = true; continue }
                    paint = h1Paint; stripped = trimmed.removePrefix("# "); topGap = 12f
                }
                else -> { paint = bodyPaint; stripped = raw }
            }
            val wrapped = wrapToLines(stripped, maxWidth) { paint.measureText(it) }
            wrapped.forEachIndexed { idx, w ->
                lines.add(TypedLine(w, paint, if (idx == 0) topGap else 0f))
            }
            if (stripped.isEmpty() && trimmed.isEmpty()) {
                lines.add(TypedLine("", bodyPaint, 0f))
            }
        }

        var pageNumber = 1
        var lineIndex = 0
        while (lineIndex < lines.size) {
            val info = PdfDocument.PageInfo.Builder(pageWidth, pageHeight, pageNumber).create()
            val page = document.startPage(info)
            val canvas = page.canvas
            val header = if (pageNumber == 1) title else context.getString(R.string.share_export_pdf_continued, title)
            canvas.drawText(header, margin.toFloat(), (margin + 22).toFloat(), pageHeaderPaint)

            var y = contentTop
            while (lineIndex < lines.size) {
                val line = lines[lineIndex]
                val lh = line.paint.fontSpacing
                val needed = line.topGap + lh
                if (y + needed > contentBottom) break
                y += line.topGap + lh // advance to baseline for this line
                if (line.text.isNotEmpty()) {
                    canvas.drawText(line.text, margin.toFloat(), y, line.paint)
                }
                lineIndex++
            }
            document.finishPage(page)
            pageNumber++
        }
        return document
    }

    /** Greedy word wrap; [measure] returns the rendered width of a string (Paint.measureText in production). */
    internal fun wrapToLines(text: String, maxWidth: Float, measure: (String) -> Float): List<String> {
        if (text.isEmpty()) return listOf("")
        val out = mutableListOf<String>()
        val words = text.split(' ')
        var current = StringBuilder()
        for (word in words) {
            val candidate = if (current.isEmpty()) word else "$current $word"
            if (measure(candidate) <= maxWidth) {
                current = StringBuilder(candidate)
            } else {
                if (current.isNotEmpty()) out.add(current.toString())
                if (measure(word) > maxWidth) {
                    var chunk = StringBuilder()
                    for (ch in word) {
                        if (measure("$chunk$ch") > maxWidth) {
                            if (chunk.isNotEmpty()) out.add(chunk.toString())
                            chunk = StringBuilder("$ch")
                        } else chunk.append(ch)
                    }
                    current = chunk
                } else current = StringBuilder(word)
            }
        }
        if (current.isNotEmpty()) out.add(current.toString())
        return if (out.isEmpty()) listOf("") else out
    }

    // ----- Audio download -----

    /**
     * One client for every audio share. Timeouts are generous so long recordings
     * on slow networks still download, but a stalled signed URL can't spin forever.
     */
    internal val audioClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .readTimeout(60, TimeUnit.SECONDS)
            .callTimeout(10, TimeUnit.MINUTES)
            .build()
    }

    private suspend fun downloadAudio(context: Context, title: String, url: String): File =
        withContext(Dispatchers.IO) {
            downloadTo(
                client = audioClient,
                url = url,
                // Pick extension carefully: signed URLs end with a JWT (...?token=eyJ.payload.sig)
                // where the last `.` is in the token, not the filename. Strip the query first.
                outFileFor = { contentType ->
                    sharedFile(context, "${safeTitle(context, title)}.${audioExtensionFor(url, contentType)}")
                },
                httpError = { code -> IllegalStateException(context.getString(R.string.share_error_audio_download, code)) },
                emptyError = { IllegalStateException(context.getString(R.string.share_error_audio_empty)) },
            )
        }

    /**
     * Downloads [url] into the file chosen by [outFileFor]. The response is closed on
     * every path, and a download that fails partway leaves no truncated file behind.
     */
    internal fun downloadTo(
        client: OkHttpClient,
        url: String,
        outFileFor: (contentType: String?) -> File,
        httpError: (code: Int) -> Exception,
        emptyError: () -> Exception,
    ): File = client.newCall(Request.Builder().url(url).build()).execute().use { response ->
        if (!response.isSuccessful) throw httpError(response.code)
        val body = response.body ?: throw emptyError()
        val outFile = outFileFor(response.header("Content-Type"))
        try {
            body.byteStream().use { input ->
                FileOutputStream(outFile).use { output -> input.copyTo(output) }
            }
        } catch (t: Throwable) {
            outFile.delete()
            throw t
        }
        outFile
    }

    private fun audioExtensionFor(url: String, contentType: String?): String {
        // 1. Try the URL path (strip query first).
        val path = url.substringBefore('?')
        val pathExt = path.substringAfterLast('.', "").lowercase()
        if (pathExt.matches(Regex("^[a-z0-9]{2,5}$"))) {
            // Looks like a real extension.
            return pathExt
        }
        // 2. Fall back to Content-Type → extension.
        return when (contentType?.substringBefore(';')?.trim()?.lowercase()) {
            "audio/mp4", "audio/m4a", "audio/x-m4a" -> "m4a"
            "audio/mpeg", "audio/mp3" -> "mp3"
            "audio/wav", "audio/x-wav" -> "wav"
            "audio/ogg" -> "ogg"
            "audio/aac" -> "aac"
            "audio/webm" -> "webm"
            "audio/flac" -> "flac"
            else -> "m4a"
        }
    }

    // ----- Share sheet plumbing -----

    /** The system share sheet. A phone where it cannot open gets the plain "Couldn't share." (never the raw system text). */
    private fun startShareSheet(context: Context, intent: Intent) {
        val chooser = com.kreativekoala.summaryai.ShareMeetingLinkActivity.withoutSelf(Intent.createChooser(intent, context.getString(R.string.share)), context)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        try {
            context.startActivity(chooser)
        } catch (e: android.content.ActivityNotFoundException) {
            throw IllegalStateException(context.getString(R.string.share_error_default), e)
        }
    }

    private fun shareText(context: Context, text: String) {
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, text)
        }
        startShareSheet(context, intent)
    }

    private fun shareFile(context: Context, file: File, mime: String) {
        val authority = context.packageName + FILE_PROVIDER_SUFFIX
        val uri: Uri = FileProvider.getUriForFile(context, authority, file)
        val intent = Intent(Intent.ACTION_SEND).apply {
            type = mime
            putExtra(Intent.EXTRA_STREAM, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        startShareSheet(context, intent)
    }

    private fun sharedFile(context: Context, name: String): File {
        val dir = File(context.cacheDir, SHARED_DIR).apply { if (!exists()) mkdirs() }
        return File(dir, name)
    }

    private fun safeTitle(context: Context, title: String): String =
        title.replace(Regex("[\\\\/:*?\"<>|]"), "-").trim().ifBlank { context.getString(R.string.recording_fallback) }
}
