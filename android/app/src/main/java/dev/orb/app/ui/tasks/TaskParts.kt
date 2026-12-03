package dev.orb.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import dev.orb.app.ui.chats.agentName
import dev.orb.app.ui.theme.OrbTheme

/** The state of a task as a small pill; the colour says whether it is fine, needs the person or went wrong. */
@Composable
fun TaskStatusPill(row: TaskRow, modifier: Modifier = Modifier) {
    val c = OrbTheme.colors
    val scheme = MaterialTheme.colorScheme
    val (bg: Color, fg: Color) = when {
        row.held != null || row.status == "awaiting_approval" -> c.warnSoft to c.warn
        row.status == "done" -> c.okSoft to c.ok
        row.status == "failed" || row.status == "blocked" || row.status == "limited" -> c.errSoft to scheme.error
        row.status == "running" -> scheme.primaryContainer to scheme.onPrimaryContainer
        else -> scheme.surfaceContainerHigh to c.text2
    }
    Text(
        TaskTexts.status(row.status, row.held != null), modifier.clip(RoundedCornerShape(50)).background(bg).padding(horizontal = 10.dp, vertical = 3.dp),
        style = MaterialTheme.typography.labelMedium, color = fg, maxLines = 1,
    )
}

/** «Proyecto · Claude · Sonnet» under a task's title. */
fun taskSubtitle(row: TaskRow): String =
    listOfNotNull(row.project?.takeIf { it.isNotBlank() }, agentName(row.agent), row.model?.takeIf { it.isNotBlank() }).joinToString(" · ")
