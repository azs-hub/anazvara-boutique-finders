import { compareSignals, type Confidence } from "./match.js";
import { combineSignals, type ResolveConfig, type Signals } from "./signals.js";

/** One thing to group: an existing business (with its sightings) or an unmerged sighting. */
export interface ClusterNode {
  /** A name to show in logs. */
  label: string;
  businessId?: number;
  /** The business has CRM data the user set (status, contact dates, do-not-contact). */
  hasCrmData?: boolean;
  sightingIds: number[];
  signals: Signals;
}

export interface BusinessMerge {
  survivorId: number;
  mergedId: number;
  confidence: Confidence;
  reason: string;
}

export interface Cluster {
  label: string;
  /** The business this cluster is, if it already exists (the survivor of any merge). */
  businessId?: number;
  hasCrmData: boolean;
  sightingIds: number[];
  signals: Signals;
}

export interface Join {
  /** Labels of the two sides at the time they were joined. */
  a: string;
  b: string;
  confidence: Confidence;
  reason: string;
}

export interface PossibleMatch {
  a: string;
  b: string;
  reason: string;
}

export interface ClusterResult {
  clusters: Cluster[];
  joins: Join[];
  businessMerges: BusinessMerge[];
  possible: PossibleMatch[];
}

const toCluster = (node: ClusterNode): Cluster => ({
  label: node.label,
  ...(node.businessId !== undefined && { businessId: node.businessId }),
  hasCrmData: node.hasCrmData ?? false,
  sightingIds: [...node.sightingIds],
  signals: node.signals,
});

/**
 * Groups nodes into one cluster per shop. Two clusters join on a HIGH or
 * MEDIUM match of their combined signals; joining repeats until nothing more
 * joins, so the result does not depend on which pair was seen first. Two
 * existing businesses join only if at most one has CRM data; the one with CRM
 * data, otherwise the older one, survives. Possible matches are listed between
 * the final clusters and never joined.
 */
export function clusterNodes(nodes: readonly ClusterNode[], config: ResolveConfig): ClusterResult {
  const clusters = nodes.map(toCluster);
  const joins: Join[] = [];
  const businessMerges: BusinessMerge[] = [];
  // Pairs of businesses that matched but both have CRM data: left for the user.
  const crmBlocked: PossibleMatch[] = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const a = clusters[i]!;
        const b = clusters[j]!;
        const comparison = compareSignals(a.signals, b.signals, config);
        if (comparison.kind !== "match") continue;

        if (a.businessId !== undefined && b.businessId !== undefined) {
          if (a.hasCrmData && b.hasCrmData) {
            if (!crmBlocked.some((pair) => pair.a === a.label && pair.b === b.label)) {
              crmBlocked.push({ a: a.label, b: b.label, reason: `${comparison.reason}, but both have CRM data` });
            }
            continue;
          }
          const bSurvives = b.hasCrmData || (!a.hasCrmData && b.businessId < a.businessId);
          const [survivor, merged] = bSurvives ? [b, a] : [a, b];
          businessMerges.push({
            survivorId: survivor.businessId!,
            mergedId: merged.businessId!,
            confidence: comparison.confidence,
            reason: comparison.reason,
          });
          a.businessId = survivor.businessId;
          a.label = survivor.label;
        } else if (a.businessId === undefined && b.businessId !== undefined) {
          a.businessId = b.businessId;
          a.label = b.label;
        }
        joins.push({ a: a.label, b: b.label, confidence: comparison.confidence, reason: comparison.reason });
        a.hasCrmData ||= b.hasCrmData;
        a.sightingIds.push(...b.sightingIds);
        a.signals = combineSignals(a.signals, b.signals);
        clusters.splice(j, 1);
        changed = true;
        // a has new signals: compare it again with everything after it.
        j = i;
      }
    }
  }

  const possible: PossibleMatch[] = [...crmBlocked];
  for (let i = 0; i < clusters.length; i++) {
    for (let j = i + 1; j < clusters.length; j++) {
      const comparison = compareSignals(clusters[i]!.signals, clusters[j]!.signals, config);
      if (comparison.kind === "possible") {
        possible.push({ a: clusters[i]!.label, b: clusters[j]!.label, reason: comparison.reason });
      }
    }
  }
  return { clusters, joins, businessMerges, possible };
}
