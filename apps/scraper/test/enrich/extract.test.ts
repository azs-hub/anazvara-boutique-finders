import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { extractSiteInfo, MAX_TEXT_LENGTH, nameFromTitle } from "../../src/enrich/extract.js";

const fixture = (name: string) => readFileSync(new URL(`../fixtures/sites/${name}`, import.meta.url), "utf8");

describe("extractSiteInfo", () => {
  test("JSON-LD name wins, then og:site_name, then the title; all are kept for review", () => {
    const info = extractSiteInfo(fixture("shop-jsonld.html"), "https://rangstudio.example/");

    expect(info.name).toBe("Rang Studio");
    expect(info.nameSource).toBe("json-ld");
    expect(info.candidates).toEqual([
      { source: "json-ld", value: "Rang Studio" },
      { source: "og:site_name", value: "Rang" },
      { source: "title", value: "Rang Studio" },
    ]);
    expect(info.instagram).toBe("rang.studio");
    expect(info.phone).toBe("+91 98765 43210");
  });

  test("broken JSON-LD is ignored; the title gives the name and a post link is not an Instagram profile", () => {
    const info = extractSiteInfo(fixture("shop-title-only.html"), "https://coastal.example/");

    expect(info).toMatchObject({
      name: "Coastal Lifestyle Boutique",
      nameSource: "title",
      candidates: [{ source: "title", value: "Coastal Lifestyle Boutique" }],
      instagram: "coastal_lifestyle",
      phone: null,
    });
  });

  test("a page with only boilerplate gives no name, and a too-short phone is ignored", () => {
    expect(extractSiteInfo(fixture("shop-empty.html"), "https://x.example/")).toMatchObject({
      name: null,
      nameSource: null,
      candidates: [],
      instagram: null,
      phone: null,
    });
  });
});

describe("nameFromTitle", () => {
  test("drops boilerplate segments and keeps a brand that contains a common word", () => {
    expect(nameFromTitle("Home | 1st Look Collection", "1stlook.example")).toBe("1st Look Collection");
  });

  test("prefers the segment that matches the domain", () => {
    expect(nameFromTitle("Handloom Sarees & Dupattas | Ayesha Designs", "www.ayeshadesigns.in")).toBe("Ayesha Designs");
  });

  test("returns nothing when every segment is boilerplate", () => {
    expect(nameFromTitle("Home - Welcome", "shop.example")).toBeUndefined();
  });
});

describe("page chrome is not a shop name", () => {
  const page = (head: string) => `<html><head>${head}</head><body></body></html>`;

  test("a title or og:site_name such as \"Social Media Links\" gives no name, whichever tag it comes from", () => {
    expect(extractSiteInfo(page("<title>Social Media Links</title>"), "https://modish.example/").name).toBeNull();
    expect(extractSiteInfo(page('<meta property="og:site_name" content="Linktree">'), "https://modish.example/").name).toBeNull();
    expect(extractSiteInfo(page("<title>Just a moment...</title>"), "https://modish.example/").name).toBeNull();
  });

  test("the chrome part of a title is dropped and the shop name stays", () => {
    expect(nameFromTitle("Maya Boutique | Social Media Links", "mayaboutique.example")).toBe("Maya Boutique");
  });

  test("a shop whose name only contains a similar word is kept", () => {
    expect(extractSiteInfo(page("<title>Links Boutique</title>"), "https://links.example/").name).toBe("Links Boutique");
  });
});

describe("entities left in a title", () => {
  test("a double-encoded ampersand is decoded", () => {
    expect(extractSiteInfo("<html><head><title>StyleBu &amp;amp; Couture</title></head></html>", "https://stylebu.example/").name).toBe("StyleBu & Couture");
  });
});

describe("page text", () => {
  const html = (body: string, head = "") => `<html><head>${head}</head><body>${body}</body></html>`;

  test("is the meta description, then the visible words, without scripts, styles and menus", () => {
    const info = extractSiteInfo(
      html(
        '<nav>Home About</nav><script>var x = 1;</script><style>p{color:red}</style><h1>Rang</h1><p>Block print dresses.</p><p>By artisans in Goa.</p>',
        '<meta name="description" content="Slow fashion in Goa">',
      ),
      "https://rang.example/",
    );

    expect(info.text).toBe("Slow fashion in Goa\nRang Block print dresses. By artisans in Goa.");
  });

  test("uses the main content when the page has one", () => {
    const info = extractSiteInfo(html("<div>Cookie banner</div><main><p>Curated linen.</p></main><footer>Footer</footer>"), "https://rang.example/");

    expect(info.text).toBe("Curated linen.");
  });

  test("is cut at a word near the limit", () => {
    const long = Array.from({ length: 2000 }, () => "word").join(" ");
    const text = extractSiteInfo(html(`<p>${long}</p>`), "https://rang.example/").text!;

    expect(text.length).toBeLessThanOrEqual(MAX_TEXT_LENGTH);
    expect(text.length).toBeGreaterThan(MAX_TEXT_LENGTH - 10);
    expect(text.endsWith("word")).toBe(true);
  });

  test("a page with no words gives an empty text", () => {
    expect(extractSiteInfo(html(""), "https://rang.example/").text).toBe("");
  });
});
