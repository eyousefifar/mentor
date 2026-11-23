import { describe, expect, test } from "bun:test";
import { citationLabel, citationPlace, linkifyCitations, type CiteRef } from "./citations";

const sun: CiteRef = {
  passageId: "p_7a256d9e4a7447b6d868",
  mentor: "Sun Tzu",
  sourceTitle: "On Strategy",
  kind: "markdown",
  locators: [{ page: 1, lineFrom: 5, lineTo: 10 }],
  quote: "What the scouts report is a rumor until the ground confirms it",
};

const book: CiteRef = {
  passageId: "p_a49166035a9c42496edd",
  mentor: "Sun Tzu",
  sourceTitle: "The Art of War",
  kind: "pdf",
  locators: [{ page: 14, lineFrom: 81, lineTo: 85 }],
};

describe("citation addresses", () => {
  test("a note is mentor, title, and lines — page 1 stays hidden", () => {
    expect(citationLabel(sun)).toBe("Sun Tzu · On Strategy · lines 5–10");
    expect(citationPlace(sun)).toBe("lines 5–10");
  });

  test("a pdf keeps the page", () => {
    expect(citationPlace(book)).toBe("p. 14, lines 81–85");
    expect(citationLabel(book)).toBe("Sun Tzu · The Art of War · p. 14, lines 81–85");
  });

  test("the copied id address becomes a link and the surrounding sentence stays", () => {
    const text =
      "(p_a49166035a9c42496edd | s_wxZuHS8zT6_b | L81-85) — یعنی از قبل بدانی هدف رابطه چیست. سون تزو برعکس می‌گوید: «What the scouts report is a rumor until the ground confirms it» (p_7a256d9e4a7447b6d868 | s_3sWOee5PPuXa | L5-10)";
    const linked = linkifyCitations(text, [sun, book]);
    const visible = linked.replace(/<[^>]+>/g, "");
    expect(visible).not.toMatch(/p_[0-9a-f]{8,}/i);
    expect(visible).not.toMatch(/\bs_[A-Za-z0-9_-]{8,}\b/);
    expect(linked).toContain("یعنی از قبل بدانی هدف رابطه چیست");
    expect(linked).toContain("What the scouts report is a rumor until the ground confirms it");
    expect(linked).toContain('href="#cite/p_a49166035a9c42496edd"');
    expect(linked).toContain('href="#cite/p_7a256d9e4a7447b6d868"');
    expect(linked).toContain("Sun Tzu · The Art of War · p. 14, lines 81–85");
    expect(linked).toContain("Sun Tzu · On Strategy · lines 5–10");
    expect(linked).toContain('data-testid="citation-ref"');
  });

  test("a cite token and a copied candidate header link the same way", () => {
    const linked = linkifyCitations(
      "See [[cite:p_7a256d9e4a7447b6d868]] and CANDIDATE p_a49166035a9c42496edd | source s_wxZuHS8zT6_b | mentor Sun Tzu | kind pdf | page 14 L81-85 | via fts",
      [sun, book],
    );
    expect(linked).not.toContain("CANDIDATE");
    expect(linked).not.toMatch(/s_[A-Za-z0-9_-]{8,}/);
    expect(linked.match(/data-testid="citation-ref"/g)).toHaveLength(2);
  });

  test("an unknown passage still links, using the line numbers in the address", () => {
    const linked = linkifyCitations("(p_0123456789abcdef0123 | s_wxZuHS8zT6_b | L81-85)", []);
    expect(linked).toContain('href="#cite/p_0123456789abcdef0123"');
    expect(linked).toContain("lines 81–85");
    expect(linked).not.toContain("s_wxZuHS8zT6_b");
  });
});
