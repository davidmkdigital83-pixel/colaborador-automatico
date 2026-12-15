'use client';

// Armazenamento do painel — uma API só para os dois modos:
//
// - Modo demo (sem Supabase ou NEXT_PUBLIC_DEMO_MODE=true): grava no
//   localStorage do navegador, partindo dos dados de exemplo.
// - Supabase: grava na tabela `records` (migration 0003), uma linha por
//   item, isolada por barbearia pelo RLS (claim app_metadata.establishment_id).
//
// Uso nas telas:
//   const [services, setServices, loading] = useCollection<Service>('services');
//   setServices(prev => [...prev, novo]);   // grava só o que mudou
//   const [settings, setSettings] = useDoc('settings', DEFAULT);

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { getSupabaseBrowser, isDemoMode } from './auth';
import { demoCollection, saveDemoCollection } from './data';

export type CollectionName =
  | 'services'
  | 'professionals'
  | 'clients'
  | 'appointments'
  | 'products'
  | 'packages'
  | 'loyalty'
  | 'financial'
  | 'stock'
  | 'reviews'
  | 'waitlist'
  | 'comandas'
  | 'vales'
  | 'descontos'
  | 'movements'
  | 'package_sales'
  | 'redemptions'
  | 'campaigns'
  | 'docs';

type Item = { id: string };

// ------------------------------------------------------------------
// Estado de sincronização (mostrado no topo do painel)
// ------------------------------------------------------------------

export type SyncState = { pending: number; error: string | null };
let sync: SyncState = { pending: 0, error: null };
const syncListeners = new Set<() => void>();
function setSync(patch: Partial<SyncState>) {
  sync = { ...sync, ...patch };
  syncListeners.forEach((l) => l());
}
export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (l) => {
      syncListeners.add(l);
      return () => syncListeners.delete(l);
    },
    () => sync,
    () => sync,
  );
}

// ------------------------------------------------------------------
// Barbearia da sessão (Supabase)
// ------------------------------------------------------------------

let estPromise: Promise<string | null> | null = null;

export function getCurrentEstablishmentId(): Promise<string | null> {
  if (isDemoMode()) return Promise.resolve('demo');
  if (!estPromise) {
    estPromise = (async () => {
      const sb = getSupabaseBrowser();
      if (!sb) return null;
      const { data } = await sb.auth.getSession();
      let session = data.session;
      let est = session?.user.app_metadata?.establishment_id as string | undefined;
      if (session && !est) {
        // O claim é gravado no onboarding: um token antigo ainda não o traz.
        const refreshed = await sb.auth.refreshSession();
        session = refreshed.data.session;
        est = session?.user.app_metadata?.establishment_id as string | undefined;
      }
      return est ?? null;
    })();
    estPromise.then((v) => {
      if (!v) estPromise = null;
    });
  }
  return estPromise;
}

/** Limpa os caches (ao sair da conta). */
export function resetStore() {
  estPromise = null;
  cache.clear();
}

// ------------------------------------------------------------------
// Cache por coleção, compartilhado entre telas
// ------------------------------------------------------------------

interface Entry {
  items: Item[];
  loaded: boolean;
  loading: Promise<void> | null;
  listeners: Set<() => void>;
}
const cache = new Map<string, Entry>();

function entry(name: string): Entry {
  let e = cache.get(name);
  if (!e) {
    e = { items: [], loaded: false, loading: null, listeners: new Set() };
    cache.set(name, e);
  }
  return e;
}

function emit(e: Entry) {
  e.listeners.forEach((l) => l());
}

async function load(name: string): Promise<void> {
  const e = entry(name);
  if (e.loaded) return;
  if (e.loading) return e.loading;
  e.loading = (async () => {
    if (isDemoMode()) {
      e.items = demoCollection(name) as Item[];
    } else {
      const est = await getCurrentEstablishmentId();
      const sb = getSupabaseBrowser();
      if (!est || !sb) {
        e.items = [];
      } else {
        const rows: Item[] = [];
        const page = 1000;
        for (let from = 0; ; from += page) {
          const { data, error } = await sb
            .from('records')
            .select('id, data')
            .eq('establishment_id', est)
            .eq('collection', name)
            .order('created_at', { ascending: true })
            .range(from, from + page - 1);
          if (error) {
            setSync({ error: `Não foi possível carregar ${name}: ${error.message}` });
            break;
          }
          for (const r of data ?? []) rows.push({ ...(r.data as object), id: r.id as string });
          if (!data || data.length < page) break;
        }
        e.items = rows;
      }
    }
    e.loaded = true;
    e.loading = null;
    emit(e);
  })();
  return e.loading;
}

async function persist(name: string, prev: Item[], next: Item[]) {
  if (isDemoMode()) {
    saveDemoCollection(name, next);
    return;
  }
  const sb = getSupabaseBrowser();
  const est = await getCurrentEstablishmentId();
  if (!sb || !est) {
    setSync({ error: 'Sessão sem barbearia vinculada. Entre de novo.' });
    return;
  }
  const prevById = new Map(prev.map((i) => [i.id, i]));
  const nextIds = new Set(next.map((i) => i.id));
  const upserts = next
    .filter((i) => prevById.get(i.id) !== i)
    .map((i) => {
      const { id, ...data } = i;
      return { establishment_id: est, collection: name, id, data };
    });
  const deletes = prev.filter((i) => !nextIds.has(i.id)).map((i) => i.id);
  if (!upserts.length && !deletes.length) return;

  setSync({ pending: sync.pending + 1 });
  try {
    if (upserts.length) {
      const { error } = await sb.from('records').upsert(upserts);
      if (error) throw error;
    }
    if (deletes.length) {
      const { error } = await sb
        .from('records')
        .delete()
        .eq('establishment_id', est)
        .eq('collection', name)
        .in('id', deletes);
      if (error) throw error;
    }
    setSync({ error: null });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String((err as { message?: string })?.message ?? err);
    setSync({ error: `Não foi possível salvar (${name}): ${msg}` });
  } finally {
    setSync({ pending: Math.max(0, sync.pending - 1) });
  }
}

export type Setter<T> = (next: T[] | ((prev: T[]) => T[])) => void;

/** Lê e grava uma coleção do painel. */
export function useCollection<T extends Item>(name: CollectionName): [T[], Setter<T>, boolean] {
  const e = entry(name);
  const items = useSyncExternalStore(
    (l) => {
      e.listeners.add(l);
      return () => e.listeners.delete(l);
    },
    () => e.items,
    () => e.items,
  ) as T[];
  const [loaded, setLoaded] = useState(e.loaded);

  useEffect(() => {
    let alive = true;
    load(name).then(() => alive && setLoaded(true));
    return () => {
      alive = false;
    };
  }, [name]);

  const set = useCallback<Setter<T>>(
    (next) => {
      const cur = entry(name);
      const prev = cur.items as T[];
      const value = typeof next === 'function' ? (next as (p: T[]) => T[])(prev) : next;
      if (value === prev) return;
      cur.items = value;
      emit(cur);
      void persist(name, prev, value);
    },
    [name],
  );

  return [items, set, !loaded];
}

// ------------------------------------------------------------------
// Documento único (configurações, marcações de "já enviado" etc.)
// ------------------------------------------------------------------

type DocItem<T> = { id: string; value: T };

/** Um valor único salvo (ex.: configurações). Fica na coleção `docs`. */
export function useDoc<T>(key: string, initial: T): [T, (v: T | ((p: T) => T)) => void, boolean] {
  const [items, setItems, loading] = useCollection<DocItem<T>>('docs');
  const current = items.find((i) => i.id === key);
  const value = current ? current.value : initial;
  const set = useCallback(
    (v: T | ((p: T) => T)) => {
      setItems((prev) => {
        const old = prev.find((i) => i.id === key);
        const base = old ? old.value : initial;
        const nextValue = typeof v === 'function' ? (v as (p: T) => T)(base) : v;
        const doc = { id: key, value: nextValue };
        return old ? prev.map((i) => (i.id === key ? doc : i)) : [...prev, doc];
      });
    },
    // `initial` é só o valor padrão; não precisa recriar o setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, setItems],
  );
  return [value, set, loading];
}

/** Id novo para itens criados no navegador. */
export function newId(prefix = ''): string {
  const rnd =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  return prefix ? `${prefix}-${rnd}` : rnd;
}
