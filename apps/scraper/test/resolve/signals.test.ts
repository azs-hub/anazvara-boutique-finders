import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import {
  businessSignals,
  combineSignals,
  EMPTY_SIGNALS,
  phoneDigits,
  sightingSignals,
  websiteDomain,
  type SightingInput,
} from "../../src/resolve/signals.js";

const { resolve } = loadConfig().app;
const SHARED = resolve.sharedDomains;

const sighting = (values: Partial<SightingInput>): SightingInput => ({
  source: "osm",
  externalId: "node/1",
  name: null,
  address: null,
  lat: null,
  lng: null,
  phone: null,
  website: null,
  instagram: null,
  rawJson: {},
  ...values,
});

describe("websiteDomain", () => {
  test.each([
    ["https://www.NoNasties.in/shop?x=1", "nonasties.in"],
    ["nonasties.in", "nonasties.in"],
    ["http://shop.example.com/", "shop.example.com"],
  ])("%j → %j", (url, domain) => {
    expect(websiteDomain(url, SHARED)).toBe(domain);
  });

  test.each(["https://www.instagram.com/villamor_shop", "https://m.facebook.com/x", "https://linktr.ee/x", "not a url", "", null])(
    "%j has no own domain",
    (url) => {
      expect(websiteDomain(url, SHARED)).toBeUndefined();
    },
  );
});

describe("phoneDigits", () => {
  test("keeps the last digits, splits several phones and drops short ones", () => {
    expect(phoneDigits("+91 98220-00000; 0832 225 5555", 9)).toEqual(["822000000", "322255555"]);
    expect(phoneDigits("098220 00000", 9)).toEqual(phoneDigits("+91 9822000000", 9));
    expect(phoneDigits("1234567", 9)).toEqual([]);
    expect(phoneDigits(null, 9)).toEqual([]);
  });
});

describe("sightingSignals", () => {
  test("normalizes every signal", () => {
    expect(
      sightingSignals(
        sighting({
          name: "Villa Mor - The Village Shop",
          address: "Main Road, Assagao",
          lat: 15.6,
          lng: 73.75,
          phone: "+91 98220 00000",
          website: "https://villamor.example/",
          instagram: "Villamor_Shop",
          rawJson: { "addr:housenumber": "12A" },
        }),
        resolve,
      ),
    ).toEqual({
      names: ["villa mor the village shop"],
      domains: ["villamor.example"],
      instagrams: ["villamor_shop"],
      phones: ["822000000"],
      placeIds: [],
      addresses: ["main road assagao"],
      houseNumbers: ["12a"],
      points: [{ lat: 15.6, lng: 73.75 }],
    });
  });

  test("a Places sighting's external id is its place id; an Instagram website is a handle", () => {
    const signals = sightingSignals(
      sighting({ source: "places", externalId: "ChIJabc", website: "https://instagram.com/villamor_shop/" }),
      resolve,
    );
    expect(signals.placeIds).toEqual(["ChIJabc"]);
    expect(signals.instagrams).toEqual(["villamor_shop"]);
    expect(signals.domains).toEqual([]);
  });

  test("a website sighting's external id is the place id it was read for", () => {
    const signals = sightingSignals(sighting({ source: "website", externalId: "ChIJabc", name: "Rang Studio" }), resolve);
    expect(signals.placeIds).toEqual(["ChIJabc"]);
    expect(signals.names).toEqual(["rang studio"]);
  });

  test("an empty sighting has no signals", () => {
    expect(sightingSignals(sighting({}), resolve)).toEqual(EMPTY_SIGNALS);
  });
});

describe("businessSignals and combineSignals", () => {
  test("a business's columns become signals; combining keeps each value once", () => {
    const business = businessSignals(
      {
        name: "Rang",
        address: null,
        lat: 15.5,
        lng: 73.8,
        phone: "0832 225 5555",
        websiteDomain: "rang.example",
        instagram: "@rang",
        mapsPlaceId: "ChIJx",
      },
      resolve,
    );
    expect(business).toMatchObject({ names: ["rang"], domains: ["rang.example"], instagrams: ["rang"], placeIds: ["ChIJx"] });
    const combined = combineSignals(business, sightingSignals(sighting({ name: "Rang ", lat: 15.5, lng: 73.8, phone: "0832-2255555" }), resolve));
    expect(combined.names).toEqual(["rang"]);
    expect(combined.phones).toEqual(["322255555"]);
    expect(combined.points).toHaveLength(1);
  });
});
