package dev.orb.app.ui.chats

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class LightMarkdownTableTest {
    private fun txt(c: List<Span>) = c.joinToString("") { it.text }
    private fun table(s: String) = LightMarkdown.parse(s).filterIsInstance<MdBlock.Table>().single()

    @Test fun parsesHeaderAlignmentAndRows() {
        val t = table("| Name | Qty | Mid |\n|:-----|----:|:---:|\n| a | 1 | x |\n| b | 2 | y |")
        assertEquals(listOf("Name", "Qty", "Mid"), t.header.map(::txt))
        assertEquals(listOf(ColAlign.Start, ColAlign.End, ColAlign.Center), t.align)
        assertEquals(listOf("b", "2", "y"), t.rows[1].map(::txt))
    }

    @Test fun outerPipesAreOptional() {
        val t = table("a | b\n--- | ---\n1 | 2")
        assertEquals(listOf("1", "2"), t.rows.single().map(::txt))
    }

    @Test fun escapedPipeStaysInTheCell() {
        val t = table("| a | b |\n|---|---|\n| x \\| y | z |")
        assertEquals(listOf("x | y", "z"), t.rows.single().map(::txt))
    }

    @Test fun inlineFormattingWorksInCells() {
        val t = table("| h |\n|---|\n| **bold** and `code` and [l](https://orb.dev) |")
        val c = t.rows.single().single()
        assertTrue(c.any { it.text == "bold" && it.bold })
        assertTrue(c.any { it.text == "code" && it.code })
        assertTrue(c.any { it.link == "https://orb.dev" })
    }

    @Test fun unevenRowsArePaddedAndCut() {
        val t = table("| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |")
        assertEquals(listOf("1", ""), t.rows[0].map(::txt))
        assertEquals(listOf("1", "2"), t.rows[1].map(::txt))
    }

    @Test fun headerWithoutSeparatorStaysAParagraph() {
        val b = LightMarkdown.parse("| a | b |")
        assertTrue(b.single() is MdBlock.Paragraph)
        assertTrue(LightMarkdown.parse("| a | b |\n|--").single() is MdBlock.Paragraph)
    }

    @Test fun streamingPartialRowDoesNotCrash() {
        val t = table("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 ")
        assertEquals(2, t.rows.size)
        assertEquals(listOf("3", ""), t.rows[1].map(::txt))
        assertEquals(0, table("| a | b |\n|---|---|").rows.size)
        assertEquals(1, table("| a | b |\n|---|---|\n|").rows.size)
    }

    @Test fun headerAndSeparatorWidthMustMatch() {
        assertTrue(LightMarkdown.parse("| a | b |\n|---|").none { it is MdBlock.Table })
    }

    @Test fun plainPipesAndFencedCodeAreNotTables() {
        assertTrue(LightMarkdown.parse("use a | b here\nnext line").single() is MdBlock.Paragraph)
        assertTrue(LightMarkdown.parse("cmd | grep x\n--- | ---x").none { it is MdBlock.Table })
        val code = LightMarkdown.parse("```\n| a | b |\n|---|---|\n| 1 | 2 |\n```")
        assertTrue(code.single() is MdBlock.Code)
    }

    @Test fun tableEndsAtBlankLineAndTextContinues() {
        val b = LightMarkdown.parse("Intro\n| a | b |\n|---|---|\n| 1 | 2 |\n\nAfter")
        assertEquals(listOf("Paragraph", "Table", "Paragraph"), b.map { it::class.simpleName })
    }

    @Test fun columnWidthsAreClampedSoLongCellsWrap() {
        val t = table("| a | b |\n|---|---|\n| ${"x".repeat(500)} | y |")
        assertEquals(listOf(220, 56), t.columnWidthsDp())
    }

    @Test fun aTableWiderThanThirtyColumnsIsPlainText() {
        val wide = (1..31).joinToString("|", "|", "|") { "h$it" }
        val delim = (1..31).joinToString("|", "|", "|") { "---" }
        assertTrue(LightMarkdown.parse("$wide\n$delim\n$wide").none { it is MdBlock.Table })
        val ok = (1..30).joinToString("|", "|", "|") { "h$it" }
        val okDelim = (1..30).joinToString("|", "|", "|") { "---" }
        assertEquals(1, LightMarkdown.parse("$ok\n$okDelim\n$ok").filterIsInstance<MdBlock.Table>().size)
    }

    @Test fun aTableWithMoreThanThreeHundredRowsIsPlainText() {
        fun rows(n: Int) = (1..n).joinToString("\n") { "| r$it | x |" }
        assertEquals(300, table("| a | b |\n|---|---|\n${rows(300)}").rows.size)
        assertTrue(LightMarkdown.parse("| a | b |\n|---|---|\n${rows(301)}").none { it is MdBlock.Table })
    }
}
