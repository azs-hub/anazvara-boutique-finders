import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { extractSiteInfo, nameFromTitle } from "../../src/enrich/extract.js";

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

    expect(info).toEqual({
      name: "Coastal Lifestyle Boutique",
      nameSource: "title",
      candidates: [{ source: "title", value: "Coastal Lifestyle Boutique" }],
      instagram: "coastal_lifestyle",
      phone: null,
    });
  });

  test("a page with only boilerplate gives no name, and a too-short phone is ignored", () => {
    expect(extractSiteInfo(fixture("shop-empty.html"), "https://x.example/")).toEqual({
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
