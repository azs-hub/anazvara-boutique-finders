import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { loadConfig } from "@anazvara/shared";
import { clusterNodes, type ClusterNode } from "../../src/resolve/cluster.js";
import { sightingSignals, type SightingInput } from "../../src/resolve/signals.js";

const { resolve } = loadConfig().app;

type FixtureSighting = Partial<SightingInput> & Pick<SightingInput, "source" | "externalId"> & { id: number };
interface Case {
  name: string;
  sightings: FixtureSighting[];
  groups: number[][];
  confidence?: "high" | "medium";
  possible?: number;
}
const { cases } = JSON.parse(readFileSync(new URL("../fixtures/lookalikes.json", import.meta.url), "utf8")) as {
  cases: Case[];
};

const node = (sighting: FixtureSighting): ClusterNode => ({
  label: sighting.name ?? sighting.externalId,
  sightingIds: [sighting.id],
  signals: sightingSignals(
    {
      name: null,
      address: null,
      lat: null,
      lng: null,
      phone: null,
      website: null,
      instagram: null,
      rawJson: {},
      ...sighting,
    },
    resolve,
  ),
});

const groupsOf = (sightings: readonly FixtureSighting[]) =>
  clusterNodes(sightings.map(node), resolve)
    .clusters.map((cluster) => [...cluster.sightingIds].sort((a, b) => a - b))
    .sort((a, b) => a[0]! - b[0]!);

describe.each(cases)("$name", (fixture) => {
  test("groups", () => {
    expect(groupsOf(fixture.sightings)).toEqual(fixture.groups);
  });

  test("the input order does not change the groups", () => {
    expect(groupsOf([...fixture.sightings].reverse())).toEqual(fixture.groups);
  });

  if (fixture.confidence !== undefined) {
    test(`joined with ${fixture.confidence} confidence`, () => {
      const { joins } = clusterNodes(fixture.sightings.map(node), resolve);
      expect(joins.length).toBeGreaterThan(0);
      expect(joins.every((join) => join.confidence === fixture.confidence)).toBe(true);
    });
  }

  if (fixture.possible !== undefined) {
    test(`${fixture.possible} possible match(es) logged, not merged`, () => {
      expect(clusterNodes(fixture.sightings.map(node), resolve).possible).toHaveLength(fixture.possible!);
    });
  }
});
