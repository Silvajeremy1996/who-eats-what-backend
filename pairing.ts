/**
 * PAIRING — backend stub (in-memory).
 * ============================================================================
 * Mirrors the app's pairing contract (app/src/services/pairing.ts): one
 * deliberate pairing between two phones, PERMANENT until a player unpairs
 * from the Players popup. The real flow adds a BLE nearby-discovery
 * handshake in front of these same calls — the record shape and endpoints
 * do not change.
 *
 * STUB STATE: records live in a Map and vanish when the server restarts.
 * Real deployment swaps the Map for a database behind this same interface.
 */

export interface PairingRecord {
  pairingId: string;
  /** Device that created the pairing (player 1). */
  deviceId: string;
  partnerDeviceId: string | null;
  createdAt: string;
  /** ISO timestamp once the partner has joined; null while waiting. */
  pairedAt: string | null;
}

export interface PairingStore {
  createPairing(deviceId: string): PairingRecord;
  getPairing(pairingId: string): PairingRecord | null;
  /** Join an existing pairing as the partner. Null if not found/full. */
  joinPairing(pairingId: string, partnerDeviceId: string): PairingRecord | null;
  /** The other device in a pairing, or null if unpaired/unknown. */
  partnerOf(pairingId: string, deviceId: string): string | null;
  /** Deliberate unpair (Players popup only). True if a record was removed. */
  removePairing(pairingId: string): boolean;
}

class InMemoryPairingStore implements PairingStore {
  private records = new Map<string, PairingRecord>();

  createPairing(deviceId: string): PairingRecord {
    const record: PairingRecord = {
      pairingId: crypto.randomUUID(),
      deviceId,
      partnerDeviceId: null,
      createdAt: new Date().toISOString(),
      pairedAt: null,
    };
    this.records.set(record.pairingId, record);
    return record;
  }

  getPairing(pairingId: string): PairingRecord | null {
    return this.records.get(pairingId) ?? null;
  }

  joinPairing(pairingId: string, partnerDeviceId: string): PairingRecord | null {
    const record = this.records.get(pairingId);
    if (!record || record.partnerDeviceId) return null;
    record.partnerDeviceId = partnerDeviceId;
    record.pairedAt = new Date().toISOString();
    return record;
  }

  partnerOf(pairingId: string, deviceId: string): string | null {
    const record = this.records.get(pairingId);
    if (!record) return null;
    if (record.deviceId === deviceId) return record.partnerDeviceId;
    if (record.partnerDeviceId === deviceId) return record.deviceId;
    return null;
  }

  removePairing(pairingId: string): boolean {
    return this.records.delete(pairingId);
  }
}

export const pairingStore: PairingStore = new InMemoryPairingStore();
