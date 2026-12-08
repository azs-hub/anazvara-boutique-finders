import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { closestMiss, instagramMatch, matchesShop, whyNotShopSite } from "../../src/enrich/matchShop.js";
import type { SearchHit } from "../../src/enrich/siteSearch.js";

const shared = loadConfig().app.resolve.sharedDomains;
const hit = (url: string, title: string, snippet = ""): SearchHit => ({ url, title, snippet });
const sutra = { name: "Sutra Boutique", city: "Assagao" };

describe("matchesShop (rule A: strict)", () => {
  test("accepts the shop's own site: name in the domain or title, and the city in the text", () => {
    expect(matchesShop(sutra, hit("https://sutraboutique.example/", "Sutra Boutique | Handloom and linen, Assagao, Goa"), shared)).toBe(true);
    expect(matchesShop(sutra, hit("https://www.sutraboutique.in/", "Welcome", "A boutique in Assagao, Goa."), shared)).toBe(true);
  });

  test("accents and punctuation do not matter", () => {
    expect(matchesShop({ name: "Café Léa", city: "Panaji" }, hit("https://cafelea.example/", "Cafe Lea - Panaji"), shared)).toBe(true);
  });

  test("a name in the title is enough when the domain says nothing", () => {
    expect(matchesShop(sutra, hit("https://xyz123.example/", "Sutra Boutique, Assagao"), shared)).toBe(true);
  });

  test("rejects when the city is missing from the title and the extract", () => {
    expect(matchesShop(sutra, hit("https://sutraboutique.example/", "Sutra Boutique | Handloom", "Linen clothing."), shared)).toBe(false);
  });

  test("rejects shared hosts, even with the right name and city", () => {
    expect(matchesShop(sutra, hit("https://www.instagram.com/sutra.boutique/", "Sutra Boutique, Assagao"), shared)).toBe(false);
    expect(matchesShop(sutra, hit("https://www.justdial.com/Goa/Sutra-Boutique-Assagao", "Sutra Boutique, Assagao"), shared)).toBe(false);
  });

  test("rejects a different shop with a similar name", () => {
    expect(matchesShop(sutra, hit("https://sutrabridalboutique.example/", "Sutra Bridal Boutique, Assagao"), shared)).toBe(false);
  });

  test("rejects a hit about something else", () => {
    expect(matchesShop(sutra, hit("https://goatravel.example/", "Best things to do in Assagao, Goa"), shared)).toBe(false);
  });

  test("rejects when the shop has no name or no city", () => {
    expect(matchesShop({ name: "", city: "Assagao" }, hit("https://a.example/", "x, Assagao"), shared)).toBe(false);
    expect(matchesShop({ name: "Sutra Boutique", city: " " }, hit("https://sutraboutique.example/", "Sutra Boutique"), shared)).toBe(false);
  });

  test("the threshold can be raised", () => {
    const close = hit("https://sutra-boutiqe.example/", "Sutra Boutiqe, Assagao");
    expect(matchesShop(sutra, close, shared, 0.9)).toBe(true);
    expect(matchesShop(sutra, close, shared, 0.99)).toBe(false);
  });
});

describe("whyNotShopSite", () => {
  test("says why, from the right site to the wrong one", () => {
    expect(whyNotShopSite(sutra, hit("https://sutraboutique.example/", "Sutra Boutique, Assagao"), shared)).toBeUndefined();
    expect(whyNotShopSite(sutra, hit("https://sutraboutique.example/", "Sutra Boutique"), shared)).toBe("city missing");
    expect(whyNotShopSite(sutra, hit("https://other.example/", "Other, Assagao"), shared)).toBe("name differs");
    expect(whyNotShopSite(sutra, hit("https://www.instagram.com/sutra/", "Sutra Boutique, Assagao"), shared)).toBe("shared site");
    expect(whyNotShopSite({ name: "", city: "x" }, hit("https://a.example/", "a"), shared)).toBe("no name or city");
  });

  test("closestMiss picks the reason nearest to a match", () => {
    expect(closestMiss(["shared site", "city missing", "name differs"])).toBe("city missing");
    expect(closestMiss(["shared site", "name differs"])).toBe("name differs");
    expect(closestMiss([])).toBeUndefined();
  });
});

describe("instagramMatch", () => {
  test("takes the account and the name Instagram shows when both fit", () => {
    expect(instagramMatch(sutra, hit("https://www.instagram.com/sutra.boutique/", "Sutra Boutique (@sutra.boutique) • Instagram", "Boutique in Assagao, Goa."))).toEqual({
      handle: "sutra.boutique",
      name: "Sutra Boutique",
    });
  });

  test("a match by account name alone keeps no name", () => {
    expect(instagramMatch(sutra, hit("https://www.instagram.com/sutraboutique/", "Handloom (@sutraboutique) • Instagram", "Assagao"))).toEqual({ handle: "sutraboutique" });
  });

  test("rejects: no city, another name, a post, or another site", () => {
    expect(instagramMatch(sutra, hit("https://www.instagram.com/sutra.boutique/", "Sutra Boutique (@sutra.boutique) • Instagram", "Fashion."))).toBeUndefined();
    expect(instagramMatch(sutra, hit("https://www.instagram.com/other/", "Other Shop (@other) • Instagram", "Assagao"))).toBeUndefined();
    expect(instagramMatch(sutra, hit("https://www.instagram.com/p/abc/", "Sutra Boutique, Assagao"))).toBeUndefined();
    expect(instagramMatch(sutra, hit("https://www.facebook.com/sutra", "Sutra Boutique, Assagao"))).toBeUndefined();
  });
});
