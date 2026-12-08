import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { matchesShop } from "../../src/enrich/matchShop.js";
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
