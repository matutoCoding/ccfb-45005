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
import { getDB, idbAll, idbByIndex, idbDelete, idbGet, idbPut, newId } from './db';

// ---------------------------------------------------------------- 通用 CRUD

function repo<T extends { id: string }>(store: Parameters<typeof idbPut>[0], caveIndexed = true) {
  return {
    async put(item: T): Promise<T> {
      await idbPut(store, item);
      return item;
    },
    async get(id: string): Promise<T | undefined> {
      return idbGet(store, id) as Promise<T | undefined>;
    },
    async all(): Promise<T[]> {
      return idbAll<T>(store);
    },
    async byCave(caveId: string): Promise<T[]> {
      if (!caveIndexed) return this.all();
      return idbByIndex<T>(store, 'byCave', caveId);
    },
    async remove(id: string): Promise<void> {
      await idbDelete(store, id);
    },
  };
}

export const caveRepo = {
  ...repo<Cave>('caves'),
  async create(name: string, location: string, orientationAzimuth: number, latitude: number, longitude: number, note = ''): Promise<Cave> {
    const cave: Cave = {
      id: newId('cave'),
      name, location, orientationAzimuth, latitude, longitude, note,
      createdAt: Date.now(),
    };
    await idbPut('caves', cave);
    return cave;
  },
};

export const epochRepo = {
  ...repo<Epoch>('epochs'),
  async byCave(caveId: string): Promise<Epoch[]> {
    const list = await idbByIndex<Epoch>('epochs', 'byCave', caveId);
    return list.sort((a, b) => a.scannedAt - b.scannedAt);
  },
};

export const landmarkRepo = {
  ...repo<LandmarkPair>('landmarks'),
  async pairs(srcEpochId: string, refEpochId: string): Promise<LandmarkPair[]> {
    const all = await idbAll<LandmarkPair>('landmarks');
    return all.filter((l) => l.srcEpochId === srcEpochId && l.refEpochId === refEpochId);
  },
};

export const registrationRepo = repo<Registration>('registrations');
export const differenceRepo = repo<DifferenceResult>('differences');
export const partitionRepo = repo<Partition>('partitions');
export const diseaseRepo = repo<DiseaseAnnotation>('diseases');
export const solarRepo = repo<SolarResult>('solar');
export const profileRepo = repo<ProfileSection>('profiles');
export const reportRepo = repo<ReportRecord>('reports');

// ---------------------------------------------------------------- 八叉树 / Blob

export const octreeRepo = {
  async saveNodes(nodes: OctreeNode[]): Promise<void> {
    const db = await getDB();
    const tx = db.transaction('octreeNodes', 'readwrite');
    await Promise.all(nodes.map((n) => tx.store.put(n)));
    await tx.done;
  },
  async byEpoch(epochId: string): Promise<OctreeNode[]> {
    return idbByIndex<OctreeNode>('octreeNodes', 'byEpoch', epochId);
  },
  async root(epochId: string): Promise<OctreeNode | undefined> {
    const nodes = await this.byEpoch(epochId);
    return nodes.find((n) => n.parentId === null);
  },
};

export const blobRepo = {
  async put(key: string, bytes: ArrayBuffer): Promise<void> {
    const db = await getDB();
    await db.put('blobs', bytes, key);
  },
  async get(key: string): Promise<ArrayBuffer | undefined> {
    const db = await getDB();
    return db.get('blobs', key);
  },
  async delete(key: string): Promise<void> {
    const db = await getDB();
    await db.delete('blobs', key);
  },
  async deleteByPrefix(prefix: string): Promise<void> {
    const db = await getDB();
    const keys = await db.getAllKeys('blobs');
    const tx = db.transaction('blobs', 'readwrite');
    await Promise.all(keys.filter((k) => typeof k === 'string' && k.startsWith(prefix)).map((k) => tx.store.delete(k)));
    await tx.done;
  },
};

export const mediaRepo = {
  async put(key: string, type: string, bytes: ArrayBuffer): Promise<void> {
    const db = await getDB();
    await db.put('media', { key, type, bytes, createdAt: Date.now() }, key);
  },
  async get(key: string) {
    const db = await getDB();
    return db.get('media', key);
  },
  async remove(key: string): Promise<void> {
    const db = await getDB();
    await db.delete('media', key);
  },
};

/** 级联删除洞窟全部数据 */
export async function deleteCaveCascade(caveId: string): Promise<void> {
  const epochs = await epochRepo.byCave(caveId);
  for (const ep of epochs) {
    await blobRepo.deleteByPrefix(`chunk/${ep.id}/`);
    await blobRepo.deleteByPrefix(`scalar/${ep.id}/`);
    const nodes = await octreeRepo.byEpoch(ep.id);
    const db = await getDB();
    const tx = db.transaction('octreeNodes', 'readwrite');
    await Promise.all(nodes.map((n) => tx.store.delete(n.id)));
    await tx.done;
  }
  const stores: Parameters<typeof idbDelete>[0][] = [
    'epochs', 'landmarks', 'registrations', 'differences',
    'partitions', 'diseases', 'solar', 'profiles', 'reports',
  ];
  for (const s of stores) {
    const items = await idbByIndex<{ id: string }>(s, 'byCave', caveId);
    for (const it of items) await idbDelete(s, it.id);
  }
  await idbDelete('caves', caveId);
}
