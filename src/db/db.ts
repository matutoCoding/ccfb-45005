import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type {
  Cave,
  DifferenceResult,
  DiseaseAnnotation,
  Epoch,
  LandmarkPair,
  OctreeNode,
  Partition,
  ProfileSection,
  Registration,
  ReportRecord,
  SolarResult,
} from '../types';

interface GrottoDB extends DBSchema {
  caves: { key: string; value: Cave };
  epochs: { key: string; value: Epoch; indexes: { byCave: string } };
  landmarks: { key: string; value: LandmarkPair; indexes: { byCave: string } };
  registrations: { key: string; value: Registration; indexes: { byCave: string } };
  differences: { key: string; value: DifferenceResult; indexes: { byCave: string } };
  partitions: { key: string; value: Partition; indexes: { byCave: string } };
  diseases: { key: string; value: DiseaseAnnotation; indexes: { byCave: string } };
  solar: { key: string; value: SolarResult; indexes: { byCave: string } };
  profiles: { key: string; value: ProfileSection; indexes: { byCave: string } };
  reports: { key: string; value: ReportRecord; indexes: { byCave: string } };
  octreeNodes: { key: string; value: OctreeNode; indexes: { byEpoch: string } };
  blobs: { key: string; value: ArrayBuffer };
  media: { key: string; value: { key: string; type: string; bytes: ArrayBuffer; createdAt: number } };
  kv: { key: string; value: unknown };
}

const DB_NAME = 'grotto-weathering';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<GrottoDB>> | null = null;

export function getDB(): Promise<IDBPDatabase<GrottoDB>> {
  if (!dbPromise) {
    dbPromise = openDB<GrottoDB>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        db.createObjectStore('caves');
        const ep = db.createObjectStore('epochs');
        ep.createIndex('byCave', 'caveId');
        const lm = db.createObjectStore('landmarks');
        lm.createIndex('byCave', 'caveId');
        const rg = db.createObjectStore('registrations');
        rg.createIndex('byCave', 'caveId');
        const df = db.createObjectStore('differences');
        df.createIndex('byCave', 'caveId');
        const pt = db.createObjectStore('partitions');
        pt.createIndex('byCave', 'caveId');
        const ds = db.createObjectStore('diseases');
        ds.createIndex('byCave', 'caveId');
        const so = db.createObjectStore('solar');
        so.createIndex('byCave', 'caveId');
        const pf = db.createObjectStore('profiles');
        pf.createIndex('byCave', 'caveId');
        const rp = db.createObjectStore('reports');
        rp.createIndex('byCave', 'caveId');
        const on = db.createObjectStore('octreeNodes');
        on.createIndex('byEpoch', 'epochId');
        db.createObjectStore('blobs');
        db.createObjectStore('media');
        db.createObjectStore('kv');
      },
    });
  }
  return dbPromise;
}

type StoreName = keyof GrottoDB;

export async function idbPut(store: StoreName, value: unknown): Promise<void> {
  const db = await getDB();
  await db.put(store as never, value as never);
}

export async function idbGet(store: StoreName, key: string): Promise<unknown> {
  const db = await getDB();
  return db.get(store as never, key);
}

export async function idbAll<T>(store: StoreName): Promise<T[]> {
  const db = await getDB();
  return db.getAll(store as never) as Promise<T[]>;
}

export async function idbByIndex<T>(
  store: StoreName,
  index: string,
  value: string,
): Promise<T[]> {
  const db = await getDB();
  return db.getAllFromIndex(store as never, index as never, value as never) as Promise<T[]>;
}

export async function idbDelete(store: StoreName, key: string): Promise<void> {
  const db = await getDB();
  await db.delete(store as never, key);
}

export function newId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 估算已用存储（字节） */
export async function storageUsage(): Promise<{ usage: number; quota: number }> {
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return { usage: est.usage ?? 0, quota: est.quota ?? 0 };
  }
  return { usage: 0, quota: 0 };
}
