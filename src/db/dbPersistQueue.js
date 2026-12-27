/**
 * DB-mode persist queue: coalesces snapshots and drains serially.
 * Uses computeDeltaOps for zero-edit detection (no count-only fingerprint).
 */
import { computeDeltaOps } from "./deltaApply.js";
import {
  applyVersionsToClientState,
  maskBlockedGroups,
} from "./rowVersions.js";

export function createDbPersistQueue({
  applyDelta,
  onSaving,
  onSaved,
  onError,
  isOffline = () => false,
}) {
  let inFlight = false;
  let pendingSnap = null;
  let lastSavedSnap = null;
  let drainPromise = null;
  let refreshRequired = false;
  const blockedGroups = new Set();

  function snapshotForSave(snap) {
    return maskBlockedGroups(lastSavedSnap, snap, blockedGroups);
  }

  async function runDrainLoop() {
    while (pendingSnap) {
      if (isOffline() || refreshRequired) return;

      const before = lastSavedSnap;
      const rawSnap = pendingSnap;
      pendingSnap = null;
      const snap = snapshotForSave(rawSnap);

      if (!before) {
        lastSavedSnap = snap;
        return;
      }

      const ops = computeDeltaOps(before, snap);
      if (ops.length === 0) {
        lastSavedSnap = snap;
        continue;
      }

      inFlight = true;
      onSaving?.();
      try {
        const result = await applyDelta(before, snap);
        lastSavedSnap = applyVersionsToClientState(snap, result?.applied || []);
        if (pendingSnap) {
          pendingSnap = applyVersionsToClientState(pendingSnap, result?.applied || []);
        }
        onSaved?.({ ops, result });
      } catch (err) {
        const body = err.body || {};
        if (err.code === "REFRESH_REQUIRED" || body.code === "REFRESH_REQUIRED") {
          refreshRequired = true;
          pendingSnap = rawSnap;
          onError?.(err);
          return;
        }
        if (err.code === "VERSION_CONFLICT" || body.code === "VERSION_CONFLICT") {
          const applied = body.applied || [];
          const conflicts = body.conflicts || [];
          if (!conflicts.length) {
            pendingSnap = rawSnap;
            onError?.(err);
            return;
          }
          for (const conflict of conflicts) {
            if (conflict.groupKey) blockedGroups.add(conflict.groupKey);
          }
          const nextBaseline = maskBlockedGroups(lastSavedSnap, rawSnap, blockedGroups);
          lastSavedSnap = applyVersionsToClientState(nextBaseline, applied);
          pendingSnap = applyVersionsToClientState(rawSnap, applied);
          onError?.(err);
          return;
        }
        pendingSnap = rawSnap;
        onError?.(err);
        return;
      } finally {
        inFlight = false;
      }
    }
  }

  function drain() {
    if (isOffline() || refreshRequired) return Promise.resolve();
    if (drainPromise) return drainPromise;
    drainPromise = runDrainLoop().finally(() => {
      drainPromise = null;
    });
    return drainPromise;
  }

  function schedule(snap) {
    pendingSnap = snap;
    void drain();
  }

  function setBaseline(snap) {
    lastSavedSnap = snap;
    pendingSnap = null;
    inFlight = false;
    drainPromise = null;
    refreshRequired = false;
    blockedGroups.clear();
  }

  function pendingDeltaCount(snap) {
    if (!lastSavedSnap || !snap) return 0;
    return computeDeltaOps(lastSavedSnap, snapshotForSave(snap)).length;
  }

  function isBusy() {
    return inFlight || pendingSnap != null || drainPromise != null;
  }

  async function flush() {
    while (isBusy()) {
      await drain();
    }
  }

  function applyReturnedVersions(applied) {
    if (lastSavedSnap) lastSavedSnap = applyVersionsToClientState(lastSavedSnap, applied);
    if (pendingSnap) pendingSnap = applyVersionsToClientState(pendingSnap, applied);
  }

  function unblockGroup(groupKey) {
    blockedGroups.delete(groupKey);
  }

  function blockedGroupKeys() {
    return [...blockedGroups];
  }

  function getLastSavedSnap() {
    return lastSavedSnap;
  }

  function adoptReloadedSnapshot(snap) {
    lastSavedSnap = snap;
    pendingSnap = null;
  }

  return {
    schedule,
    setBaseline,
    pendingDeltaCount,
    drain,
    flush,
    isBusy,
    applyReturnedVersions,
    unblockGroup,
    blockedGroupKeys,
    getLastSavedSnap,
    adoptReloadedSnapshot,
  };
}
