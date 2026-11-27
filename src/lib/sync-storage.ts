import {
  InsulinLog,
  FoodLog,
  ActivityLog,
  FeelLog,
  GlucoseLog,
  UnifiedLogItem,
  UserSettings,
  COMMON_FOOD_CHIPS,
  DEFAULT_ACTIVITY_CHIPS,
} from '@/types';
import { supabase, isSupabaseConfigured } from './supabase';
import { getTodayIST } from './date-utils';
import { estimateNutrientsFromItems } from './macro-calculator';

const STORAGE_KEYS = {
  INSULIN: 't1d_insulin_logs',
  FOOD: 't1d_food_logs',
  ACTIVITY: 't1d_activity_logs',
  FEEL: 't1d_feel_logs',
  GLUCOSE: 't1d_glucose_logs',
  SETTINGS: 't1d_settings',
  QUEUE: 't1d_offline_queue',
  DISMISSED_GLUCOSE_PROMPT: 't1d_dismissed_glucose_prompt_date',
  DELETED_IDS: 't1d_deleted_ids',
};

export const DEFAULT_SETTINGS: UserSettings = {
  display_name: 'Abhishek',
  email: '',
  auth_provider: 'guest',
  is_logged_in: false,
  age: 20,
  gender: 'Male',
  height_cm: 173,
  weight_kg: 58,

  city: 'Bangalore',
  residence_area: '',
  native_location: '',
  lifestyle_note: 'Active routine & exercise',
  timezone: 'Asia/Kolkata',

  doctor_name: '',
  doctor_phone: '',
  clinic_name: '',
  emergency_contact_name: '',
  emergency_contact_phone: '',

  morning_insulin_brand: 'Regular (R)',
  morning_regular_units: 20,
  morning_target_time: '08:00',
  morning_meal_note: 'Before breakfast',

  midday_insulin_brand: 'Regular (R)',
  afternoon_regular_units: 10,
  midday_target_time: '13:30',
  midday_meal_note: 'Before lunch / body condition',

  night_insulin_brand: '30/70 Biphasic Mix',
  night_30_70_units: 25,
  night_target_time: '20:30',
  night_meal_note: 'Before dinner (Chapati / Rice)',

  correction_insulin_brand: 'Regular (R)',
  correction_default_units: 4,

  // Daily Nutrition & Macro Targets (Fitness Tracker style)
  daily_target_carbs_g: 180,
  daily_target_protein_g: 75,
  daily_target_fiber_g: 30,
  daily_max_sugar_g: 25,
  daily_max_sodium_mg: 2300,
  daily_target_calories: 2000,
  gemini_api_key: '',
  openai_api_key: '',
  groq_api_key: '',
  anthropic_api_key: '',
  openrouter_api_key: '',
  custom_ai_api_key: '',
  ai_provider: 'auto',
  ai_model: '',
  ai_custom_base_url: '',

  activity_chips: DEFAULT_ACTIVITY_CHIPS.map((a) => a.label),
  food_chips: COMMON_FOOD_CHIPS,
};

export interface SyncQueueItem {
  id: string;
  table: 'insulin_logs' | 'food_logs' | 'activity_logs' | 'feel_logs' | 'glucose_logs';
  action: 'insert' | 'update' | 'delete';
  payload: unknown;
  timestamp: string;
}

export interface SyncResult {
  synced: number;
  failed: number;
  reason?: 'NO_AUTH_SESSION' | 'OFFLINE' | 'ERROR';
  errorMessage?: string;
}

let flushPromise: Promise<SyncResult> | null = null;

const memoryLogs = {
  insulin: [] as InsulinLog[],
  food: [] as FoodLog[],
  activity: [] as ActivityLog[],
  feel: [] as FeelLog[],
  glucose: [] as GlucoseLog[],
};

type LogTable = SyncQueueItem['table'];

function notifyDataUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('t1d-data-updated'));
  }
}

export const DEFAULT_USER_ID = '00000000-0000-0000-0000-000000000001';

async function getRequiredUserId(): Promise<string> {
  const userId = await getCloudAuthUserId();
  if (userId) return userId;
  return getActiveUserId();
}

async function upsertLog<T extends { id: string; user_id: string }>(
  table: LogTable,
  log: T
): Promise<T> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const userId = await getRequiredUserId();
  const record = { ...log, user_id: log.user_id || userId };
  let { error } = await supabase.from(table).upsert(record);
  if (error && table === 'food_logs' && isMissingColumnError(error)) {
    const baseRecord = sanitizeFoodPayload(record as Record<string, unknown>);
    const retryResult = await supabase.from(table).upsert(baseRecord);
    error = retryResult.error;
  }
  if (error) {
    throw new Error(`Failed to save ${table}: ${error.message}`);
  }
  return record;
}

async function deleteLog(table: LogTable, id: string): Promise<void> {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Supabase is not configured.');
  }
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) {
    throw new Error(`Failed to delete ${table}: ${error.message}`);
  }
}

function withDatabaseTimeout<T>(operation: Promise<T>, timeoutMs = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Database request timed out.'));
    }, timeoutMs);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

async function persistLogDirectly<T extends { id: string; user_id: string }>(
  table: LogTable,
  log: T,
  action: 'insert' | 'update'
): Promise<void> {
  try {
    const saved = await withDatabaseTimeout(upsertLog(table, log));
    const current = getLocalArray<T>(table);
    const savedIndex = current.findIndex((item) => item.id === saved.id);
    if (savedIndex >= 0) current[savedIndex] = saved;
    saveLocalArray(table, current);
    acknowledgeUploadedRecords(table, new Set([saved.id]));
  } catch (error) {
    addToQueue({ id: log.id, table, action, payload: log });
    console.error(`Unable to save ${table} directly; queued for retry:`, error);
  }
}

async function deleteLogDirectly(table: LogTable, id: string): Promise<void> {
  try {
    await withDatabaseTimeout(deleteLog(table, id));
    removeDeleteFromQueue(table, id);
  } catch (error) {
    addToQueue({ id, table, action: 'delete', payload: { id } });
    console.error(`Unable to delete ${table} directly; queued for retry:`, error);
  }
}

export function getIsOnline(): boolean {
  if (typeof window === 'undefined') return true;
  return navigator.onLine;
}

export function getSettings(): UserSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw);
    // Automatic cleanup: clear placeholder mock email so user can use their real email
    if (parsed.email === 'abhishek@gmail.com') {
      parsed.email = '';
      parsed.auth_provider = 'guest';
      try {
        localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify({ ...DEFAULT_SETTINGS, ...parsed }));
      } catch {
        // ignore
      }
    }
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export async function syncSettingsToSupabase(settingsToSync?: UserSettings): Promise<{ success: boolean; error?: string }> {
  if (typeof window === 'undefined' || !isSupabaseConfigured || !supabase) {
    return { success: false, error: 'Database is not configured.' };
  }

  try {
    const settings = settingsToSync || getSettings();
    const cloudId = await getCloudAuthUserId();
    const userId = cloudId || getActiveUserId();

    const payload: Record<string, unknown> = {
      id: userId,
      display_name: settings.display_name || 'Abhishek',
      height_cm: settings.height_cm || 173,
      weight_kg: settings.weight_kg || 58,
      morning_regular_default: settings.morning_regular_units || 20,
      night_30_70_default: settings.night_30_70_units || 25,
      doctor_name: settings.doctor_name || '',
      clinic_name: settings.clinic_name || '',
      doctor_phone: settings.doctor_phone || '',
      emergency_contact_phone: settings.emergency_contact_phone || '',
      residence_area: settings.residence_area || '',
      native_location: settings.native_location || '',
      lifestyle_note: settings.lifestyle_note || '',
      city: settings.city || 'Bangalore',
      age: settings.age || 20,
      gender: settings.gender || 'Male',
      food_chips: Array.isArray(settings.food_chips) ? settings.food_chips : [],
      settings: settings,
    };

    const { error } = await supabase.from('profiles').upsert(payload);
    if (error) {
      // If error is missing column (code 42703), fallback to the 7 default columns
      if (error.code === '42703' || error.message.includes('column')) {
        const basicPayload = {
          id: userId,
          display_name: settings.display_name || 'Abhishek',
          height_cm: settings.height_cm || 173,
          weight_kg: settings.weight_kg || 58,
          morning_regular_default: settings.morning_regular_units || 20,
          night_30_70_default: settings.night_30_70_units || 25,
        };
        const { error: fallbackError } = await supabase.from('profiles').upsert(basicPayload);
        if (fallbackError) {
          console.warn('Basic profile upsert notice:', fallbackError.message);
          return { success: false, error: fallbackError.message };
        }
        return { success: true };
      }
      console.warn('Profiles upsert notice:', error.message);
      return { success: false, error: error.message };
    }

    return { success: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unknown sync error';
    console.warn('syncSettingsToSupabase error:', msg);
    return { success: false, error: msg };
  }
}

export function saveSettings(settings: Partial<UserSettings>): UserSettings {
  const current = getSettings();
  const updated = { ...current, ...settings };
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(updated));
    window.dispatchEvent(new CustomEvent('t1d-data-updated'));
    // Fire-and-forget sync to Supabase database so mobile and laptop stay synchronized
    // Only upload settings if the user is not actively logged out
    if (updated.is_logged_in !== false && localStorage.getItem('t1d_is_logged_in') !== 'false') {
      syncSettingsToSupabase(updated).catch(() => {});
    }
  }
  return updated;
}

export function getActiveUserId(): string {
  if (typeof window === 'undefined') return DEFAULT_USER_ID;
  const settings = getSettings();
  if (settings.user_id && settings.user_id.length > 10) {
    return settings.user_id;
  }
  const storedId = localStorage.getItem('t1d_user_id');
  if (storedId && storedId.length > 10) {
    return storedId;
  }
  return DEFAULT_USER_ID;
}

export async function hasActiveCloudSession(): Promise<boolean> {
  if (typeof window === 'undefined' || !isSupabaseConfigured || !supabase) return false;
  if (localStorage.getItem('t1d_is_logged_in') === 'false') return false;
  try {
    const { data } = await supabase.auth.getSession();
    return Boolean(data.session?.user);
  } catch {
    return false;
  }
}

export async function getCloudAuthUserId(): Promise<string | null> {
  if (typeof window === 'undefined' || !isSupabaseConfigured || !supabase) return null;
  if (localStorage.getItem('t1d_is_logged_in') === 'false') return null;
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.user?.id || null;
  } catch {
    return null;
  }
}

export async function signOutUser(): Promise<void> {
  if (typeof window === 'undefined') return;

  // 1. Explicitly sign out of Supabase client locally and remotely
  if (isSupabaseConfigured && supabase) {
    try {
      await supabase.auth.signOut({ scope: 'local' });
    } catch (e) {
      console.warn('Supabase auth.signOut notice:', e);
    }
  }

  // 2. Clear all cached Supabase auth tokens from localStorage & sessionStorage
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && (key.startsWith('sb-') || key.includes('-auth-token'))) {
        localStorage.removeItem(key);
      }
    }
    for (let i = sessionStorage.length - 1; i >= 0; i--) {
      const key = sessionStorage.key(i);
      if (key && (key.startsWith('sb-') || key.includes('-auth-token') || key === 't1d_oauth_in_progress')) {
        sessionStorage.removeItem(key);
      }
    }
  } catch (e) {
    console.warn('Error clearing auth tokens:', e);
  }

  // 3. Set logged out flag
  localStorage.setItem('t1d_is_logged_in', 'false');
  localStorage.removeItem('t1d_user_id');

  // 4. Reset user credentials in local settings without triggering cloud upload
  const current = getSettings();
  const updated: UserSettings = {
    ...current,
    is_logged_in: false,
    email: '',
    auth_provider: 'guest',
    user_id: undefined,
  };
  localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(updated));

  // 5. Notify the rest of the application
  window.dispatchEvent(new CustomEvent('t1d-data-updated'));
}

export function isUserLoggedIn(): boolean {
  if (typeof window === 'undefined') return false;
  // 1. Direct explicit flag
  const flag = localStorage.getItem('t1d_is_logged_in');
  if (flag === 'true') return true;
  if (flag === 'false') return false;

  // 2. Settings check
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SETTINGS);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    if (parsed.is_logged_in === true) return true;
    if (parsed.is_logged_in === false) return false;
    // Fallback: If user has their email stored
    if (parsed.email && parsed.email.trim().length > 0 && parsed.email !== 'abhishek@gmail.com') {
      localStorage.setItem('t1d_is_logged_in', 'true');
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function setUserLoggedIn(loggedIn: boolean, updates?: Partial<UserSettings>): UserSettings {
  if (typeof window !== 'undefined') {
    localStorage.setItem('t1d_is_logged_in', loggedIn ? 'true' : 'false');
    if (updates?.user_id) {
      localStorage.setItem('t1d_user_id', updates.user_id);
    } else if (!loggedIn) {
      localStorage.removeItem('t1d_user_id');
    }
  }
  return saveSettings({
    is_logged_in: loggedIn,
    ...updates,
  });
}

export function isGlucosePromptDismissedToday(): boolean {
  if (typeof window === 'undefined') return false;
  const dismissedDate = localStorage.getItem(STORAGE_KEYS.DISMISSED_GLUCOSE_PROMPT);
  return dismissedDate === getTodayIST();
}

export function dismissGlucosePromptToday(): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(STORAGE_KEYS.DISMISSED_GLUCOSE_PROMPT, getTodayIST());
  }
}

// Generic Local Storage Helpers
function getLocalArray<T>(key: string): T[] {
  const memoryKey =
    key === STORAGE_KEYS.INSULIN ? 'insulin' :
    key === STORAGE_KEYS.FOOD ? 'food' :
    key === STORAGE_KEYS.ACTIVITY ? 'activity' :
    key === STORAGE_KEYS.FEEL ? 'feel' :
    key === STORAGE_KEYS.GLUCOSE ? 'glucose' :
    null;

  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          if (memoryKey === 'insulin') memoryLogs.insulin = parsed as InsulinLog[];
          else if (memoryKey === 'food') memoryLogs.food = parsed as FoodLog[];
          else if (memoryKey === 'activity') memoryLogs.activity = parsed as ActivityLog[];
          else if (memoryKey === 'feel') memoryLogs.feel = parsed as FeelLog[];
          else if (memoryKey === 'glucose') memoryLogs.glucose = parsed as GlucoseLog[];
          return parsed as T[];
        }
      }
    } catch (error) {
      console.warn(`Unable to read local storage key ${key}:`, error);
    }
  }

  if (memoryKey) return memoryLogs[memoryKey] as T[];
  return [];
}

function saveLocalArray<T>(key: string, items: T[]): void {
  if (key === STORAGE_KEYS.INSULIN) memoryLogs.insulin = items as InsulinLog[];
  else if (key === STORAGE_KEYS.FOOD) memoryLogs.food = items as FoodLog[];
  else if (key === STORAGE_KEYS.ACTIVITY) memoryLogs.activity = items as ActivityLog[];
  else if (key === STORAGE_KEYS.FEEL) memoryLogs.feel = items as FeelLog[];
  else if (key === STORAGE_KEYS.GLUCOSE) memoryLogs.glucose = items as GlucoseLog[];

  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(key, JSON.stringify(items));
    } catch {
      // Browser 5MB storage limit exceeded! Strip giant base64 photos to ensure all 41 records, macros, and dates fit easily in <50KB.
      try {
        if (key === STORAGE_KEYS.FOOD) {
          const stripped = (items as FoodLog[]).map((f) => {
            if (f.photo_url && f.photo_url.length > 300) {
              const copy = { ...f };
              delete copy.photo_url;
              return copy;
            }
            return f;
          });
          localStorage.setItem(key, JSON.stringify(stripped));
        } else if (key === STORAGE_KEYS.QUEUE) {
          const strippedQueue = (items as SyncQueueItem[]).map((q) => {
            if (q.table === 'food_logs' && q.payload && typeof q.payload === 'object') {
              const p = { ...(q.payload as Record<string, unknown>) };
              if (typeof p.photo_url === 'string' && p.photo_url.length > 300) {
                delete p.photo_url;
              }
              return { ...q, payload: p };
            }
            return q;
          });
          localStorage.setItem(key, JSON.stringify(strippedQueue));
        }
      } catch (retryError) {
        console.error(`Unable to persist local storage key ${key} after quota stripping:`, retryError);
      }
    }
  }
  notifyDataUpdated();
}

// Helper to generate a deterministic RFC 4122 v4-formatted UUID from any input string
export function deterministicUUID(input: string): string {
  let h1 = 0xdeadbeef ^ 0;
  let h2 = 0x41c64e6d ^ 0;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const p1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const p2 = ((h2 >>> 16) & 0xffff).toString(16).padStart(4, '0');
  const p3 = '4' + ((h2 >>> 4) & 0x0fff).toString(16).padStart(3, '0');
  const p4 = (8 + ((h1 >>> 28) & 0x3)).toString(16) + ((h1 >>> 16) & 0x0fff).toString(16).padStart(3, '0');
  const p5 = (((h1 ^ h2) >>> 0).toString(16).padStart(8, '0') + ((h2 >>> 0) & 0xffff).toString(16).padStart(4, '0')).slice(0, 12);
  return `${p1}-${p2}-${p3}-${p4}-${p5}`;
}

// Time helper: parse "HH:MM" into minutes from midnight
export function timeToMinutes(timeStr?: string): number {
  if (!timeStr) return 0;
  const parts = timeStr.split(':').map(Number);
  if (parts.length >= 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
    return parts[0] * 60 + parts[1];
  }
  return 0;
}

// 1. Semantic Insulin Deduplication
export function deduplicateInsulinRecords(items: InsulinLog[]): { cleaned: InsulinLog[]; deletedIds: string[] } {
  const byDate = new Map<string, InsulinLog[]>();
  for (const item of items) {
    const list = byDate.get(item.log_date) || [];
    list.push(item);
    byDate.set(item.log_date, list);
  }

  const cleaned: InsulinLog[] = [];
  const deletedIds: string[] = [];

  Array.from(byDate.values()).forEach((dateLogs) => {
    const scheduledGroups: Record<string, InsulinLog[]> = {
      morning_regular: [],
      afternoon_regular: [],
      night_30_70: [],
    };
    const otherDoses: InsulinLog[] = [];

    for (const log of dateLogs) {
      if (log.insulin_type === 'morning_regular' || log.insulin_type === 'afternoon_regular' || log.insulin_type === 'night_30_70') {
        scheduledGroups[log.insulin_type].push(log);
      } else {
        otherDoses.push(log);
      }
    }

    // Regimen rule: At most ONE morning_regular, ONE afternoon_regular, and ONE night_30_70 per day
    for (const type of ['morning_regular', 'afternoon_regular', 'night_30_70'] as const) {
      const candidates = scheduledGroups[type];
      if (candidates.length <= 1) {
        if (candidates.length === 1) cleaned.push(candidates[0]);
        continue;
      }

      // Sort candidates: prefer taken=true, custom non-seed note, newer created_at
      candidates.sort((a, b) => {
        let aScore = a.taken ? 10 : 0;
        let bScore = b.taken ? 10 : 0;
        if (a.note && !a.note.includes('Before PG')) aScore += 5;
        if (b.note && !b.note.includes('Before PG')) bScore += 5;
        if (a.created_at && b.created_at) {
          aScore += new Date(a.created_at).getTime() / 1e12;
          bScore += new Date(b.created_at).getTime() / 1e12;
        }
        return bScore - aScore;
      });

      cleaned.push(candidates[0]);
      for (let i = 1; i < candidates.length; i++) {
        deletedIds.push(candidates[i].id);
      }
    }

    // Deduplicate correction / other doses if same units and within 45 mins
    const keptOther: InsulinLog[] = [];
    for (const log of otherDoses) {
      const logMins = timeToMinutes(log.log_time);
      const isDupe = keptOther.some((k) => {
        return k.insulin_type === log.insulin_type && k.units === log.units && Math.abs(timeToMinutes(k.log_time) - logMins) <= 45;
      });
      if (isDupe) {
        deletedIds.push(log.id);
      } else {
        keptOther.push(log);
        cleaned.push(log);
      }
    }
  });

  return { cleaned, deletedIds };
}

// 2. Semantic Food Deduplication
export function deduplicateFoodRecords(items: FoodLog[]): { cleaned: FoodLog[]; deletedIds: string[] } {
  const byDate = new Map<string, FoodLog[]>();
  for (const item of items) {
    const list = byDate.get(item.log_date) || [];
    list.push(item);
    byDate.set(item.log_date, list);
  }

  const cleaned: FoodLog[] = [];
  const deletedIds: string[] = [];

  Array.from(byDate.values()).forEach((dateLogs) => {
    const mealSlots: Record<string, FoodLog[]> = {
      breakfast: [],
      lunch: [],
      dinner: [],
    };
    const snacks: FoodLog[] = [];

    for (const log of dateLogs) {
      if (log.meal === 'breakfast' || log.meal === 'lunch' || log.meal === 'dinner') {
        mealSlots[log.meal].push(log);
      } else {
        snacks.push(log);
      }
    }

    // Regimen rule: At most ONE primary meal slot (breakfast, lunch, dinner) per calendar date
    for (const slot of ['breakfast', 'lunch', 'dinner'] as const) {
      const candidates = mealSlots[slot];
      if (candidates.length <= 1) {
        if (candidates.length === 1) cleaned.push(candidates[0]);
        continue;
      }

      // Sort: prefer log with calculated macros, photo, non-demo items, newer created_at
      candidates.sort((a, b) => {
        let aScore = 0;
        let bScore = 0;
        if ((a.carbs_g ?? 0) > 0) aScore += 20;
        if ((b.carbs_g ?? 0) > 0) bScore += 20;
        if (a.photo_url) aScore += 10;
        if (b.photo_url) bScore += 10;
        if (a.items && a.items.length > (b.items?.length || 0)) aScore += 5;
        if (b.items && b.items.length > (a.items?.length || 0)) bScore += 5;
        if (a.created_at && b.created_at) {
          aScore += new Date(a.created_at).getTime() / 1e12;
          bScore += new Date(b.created_at).getTime() / 1e12;
        }
        return bScore - aScore;
      });

      cleaned.push(candidates[0]);
      for (let i = 1; i < candidates.length; i++) {
        deletedIds.push(candidates[i].id);
      }
    }

    // Snacks: deduplicate if similar items or within 45 mins
    const keptSnacks: FoodLog[] = [];
    for (const snack of snacks) {
      const sMins = timeToMinutes(snack.log_time);
      const sNorm = (snack.items || '').trim().toLowerCase();
      const isDupe = keptSnacks.some((k) => {
        const kMins = timeToMinutes(k.log_time);
        const kNorm = (k.items || '').trim().toLowerCase();
        const sameItems = sNorm && kNorm && (sNorm.includes(kNorm) || kNorm.includes(sNorm));
        const closeTime = Math.abs(kMins - sMins) <= 45;
        return sameItems || (closeTime && sNorm === kNorm);
      });
      if (isDupe) {
        deletedIds.push(snack.id);
      } else {
        keptSnacks.push(snack);
        cleaned.push(snack);
      }
    }
  });

  return { cleaned, deletedIds };
}

// 3. Semantic Activity Deduplication
export function deduplicateActivityRecords(items: ActivityLog[]): { cleaned: ActivityLog[]; deletedIds: string[] } {
  const byDate = new Map<string, ActivityLog[]>();
  for (const item of items) {
    const list = byDate.get(item.log_date) || [];
    list.push(item);
    byDate.set(item.log_date, list);
  }

  const cleaned: ActivityLog[] = [];
  const deletedIds: string[] = [];

  Array.from(byDate.values()).forEach((dateLogs) => {
    const kept: ActivityLog[] = [];
    for (const act of dateLogs) {
      const actMins = timeToMinutes(act.log_time);
      const dupeIndex = kept.findIndex((k) => {
        if (k.activity_type !== act.activity_type) return false;
        // Same activity type within 90 mins (e.g. 6:15 AM run vs 6:30 AM run)
        const diff = Math.abs(timeToMinutes(k.log_time) - actMins);
        return diff <= 90;
      });

      if (dupeIndex >= 0) {
        const existingDupe = kept[dupeIndex];
        // If the new one has longer duration or custom note, prefer it over generic demo
        const preferAct =
          (act.duration_min || 0) > (existingDupe.duration_min || 0) ||
          (act.note && !act.note.includes('Koramangala park'));

        if (preferAct) {
          deletedIds.push(existingDupe.id);
          kept[dupeIndex] = act;
        } else {
          deletedIds.push(act.id);
        }
      } else {
        kept.push(act);
      }
    }
    cleaned.push(...kept);
  });

  return { cleaned, deletedIds };
}

// 4. Semantic Feel Deduplication
export function deduplicateFeelRecords(items: FeelLog[]): { cleaned: FeelLog[]; deletedIds: string[] } {
  const byDate = new Map<string, FeelLog[]>();
  for (const item of items) {
    const list = byDate.get(item.log_date) || [];
    list.push(item);
    byDate.set(item.log_date, list);
  }

  const cleaned: FeelLog[] = [];
  const deletedIds: string[] = [];

  Array.from(byDate.values()).forEach((dateLogs) => {
    const kept: FeelLog[] = [];
    for (const fl of dateLogs) {
      const flMins = timeToMinutes(fl.log_time);
      const dupeIndex = kept.findIndex((k) => Math.abs(timeToMinutes(k.log_time) - flMins) <= 60);
      if (dupeIndex >= 0) {
        const existingDupe = kept[dupeIndex];
        const preferFl = (fl.symptoms?.length || 0) > (existingDupe.symptoms?.length || 0);
        if (preferFl) {
          deletedIds.push(existingDupe.id);
          kept[dupeIndex] = fl;
        } else {
          deletedIds.push(fl.id);
        }
      } else {
        kept.push(fl);
      }
    }
    cleaned.push(...kept);
  });

  return { cleaned, deletedIds };
}

// 5. Semantic Glucose Deduplication
export function deduplicateGlucoseRecords(items: GlucoseLog[]): { cleaned: GlucoseLog[]; deletedIds: string[] } {
  const byDate = new Map<string, GlucoseLog[]>();
  for (const item of items) {
    const list = byDate.get(item.log_date) || [];
    list.push(item);
    byDate.set(item.log_date, list);
  }

  const cleaned: GlucoseLog[] = [];
  const deletedIds: string[] = [];

  Array.from(byDate.values()).forEach((dateLogs) => {
    const kept: GlucoseLog[] = [];
    for (const g of dateLogs) {
      const gMins = timeToMinutes(g.log_time);
      const isDupe = kept.find((k) => Math.abs(timeToMinutes(k.log_time) - gMins) <= 20);
      if (isDupe) {
        deletedIds.push(g.id);
      } else {
        kept.push(g);
      }
    }
    cleaned.push(...kept);
  });

  return { cleaned, deletedIds };
}

// Helper to merge local and remote arrays without duplicates
export function mergeRecordsById<T extends { id: string }>(
  existing: T[],
  incoming: T[],
  pendingUpdateIds?: Set<string>
): T[] {
  const map = new Map<string, T>();
  existing.forEach((item) => map.set(item.id, item));
  incoming.forEach((item) => {
    // If the local item has a pending update in the offline queue, DO NOT overwrite it with stale remote data!
    if (pendingUpdateIds && pendingUpdateIds.has(item.id)) {
      return;
    }
    map.set(item.id, item);
  });
  return Array.from(map.values());
}

// Helper to preserve locally stored macros if the remote Supabase table lacks them
export function mergeFoodRecords(
  existing: FoodLog[],
  incoming: FoodLog[],
  pendingUpdateIds?: Set<string>
): FoodLog[] {
  const map = new Map<string, FoodLog>();
  existing.forEach((item) => map.set(item.id, item));
  incoming.forEach((remote) => {
    const local = map.get(remote.id);
    if (local) {
      if (pendingUpdateIds && pendingUpdateIds.has(remote.id)) {
        // Local has pending changes that shouldn't be overwritten by stale remote data
        return;
      }
      map.set(remote.id, {
        ...remote,
        carbs_g: remote.carbs_g ?? local.carbs_g,
        protein_g: remote.protein_g ?? local.protein_g,
        fiber_g: remote.fiber_g ?? local.fiber_g,
        sugar_g: remote.sugar_g ?? local.sugar_g,
        sodium_mg: remote.sodium_mg ?? local.sodium_mg,
        calories: remote.calories ?? local.calories,
      });
    } else {
      map.set(remote.id, remote);
    }
  });
  return Array.from(map.values());
}

export function pruneLocalFoodPhotos(): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.FOOD);
    if (raw && (raw.includes('data:image') || raw.includes('"photo_url"'))) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        let changed = false;
        const cleaned = parsed.map((item: FoodLog) => {
          if (item.photo_url) {
            changed = true;
            const copy = { ...item };
            delete copy.photo_url;
            return copy;
          }
          return item;
        });
        if (changed) {
          localStorage.setItem(STORAGE_KEYS.FOOD, JSON.stringify(cleaned));
          memoryLogs.food = cleaned;
        }
      }
    }
  } catch {
    // ignore
  }
}

if (typeof window !== 'undefined') {
  pruneLocalFoodPhotos();
}

function sanitizeFoodPayload<T extends Record<string, unknown>>(payload: T): Record<string, unknown> {
  const base = { ...payload };
  delete base.photo_url;
  delete base.carbs_g;
  delete base.protein_g;
  delete base.fiber_g;
  delete base.sugar_g;
  delete base.sodium_mg;
  delete base.calories;
  return base;
}

function isMissingColumnError(error?: { message?: string; details?: string; code?: string } | null): boolean {
  if (!error) return false;
  if (error.code === 'PGRST204' || error.code === '42703') return true;
  const msg = `${error.message || ''} ${error.details || ''}`.toLowerCase();
  return (
    msg.includes('column') ||
    msg.includes('does not exist') ||
    msg.includes('schema cache') ||
    msg.includes('could not find')
  );
}

// Deletion Tombstone Tracking
export interface DeletedIdRecord {
  table: SyncQueueItem['table'];
  deletedAt: string;
}

export function getDeletedIdsMap(): Record<string, DeletedIdRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DELETED_IDS);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function markIdAsDeleted(id: string, table: SyncQueueItem['table']): void {
  if (typeof window === 'undefined') return;
  try {
    const map = getDeletedIdsMap();
    map[id] = { table, deletedAt: new Date().toISOString() };
    localStorage.setItem(STORAGE_KEYS.DELETED_IDS, JSON.stringify(map));
  } catch (err) {
    console.error('Failed to mark ID as deleted:', err);
  }
}

export function isIdDeleted(id: string): boolean {
  const map = getDeletedIdsMap();
  return Boolean(map[id]);
}

export async function executeDirectDelete(
  table: SyncQueueItem['table'],
  id: string
): Promise<boolean> {
  if (typeof window === 'undefined' || !getIsOnline() || !isSupabaseConfigured || !supabase) {
    return false;
  }
  try {
    const { error } = await supabase.from(table).delete().eq('id', id);
    if (error) {
      console.warn(`Direct delete failed for ${table}/${id}:`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`Direct delete network failure for ${table}/${id}:`, err);
    return false;
  }
}

function removeDeleteFromQueue(table: SyncQueueItem['table'], id: string): void {
  const queue = getOfflineQueue();
  const remaining = queue.filter(
    (item) => !(item.table === table && item.id === id && item.action === 'delete')
  );
  if (remaining.length !== queue.length) {
    saveLocalArray(STORAGE_KEYS.QUEUE, remaining);
  }
}

function acknowledgeUploadedRecords(table: SyncQueueItem['table'], uploadedIds: Set<string>): void {
  if (uploadedIds.size === 0) return;
  const queue = getOfflineQueue();
  const remaining = queue.filter(
    (item) => !(item.table === table && item.action !== 'delete' && uploadedIds.has(item.id))
  );
  if (remaining.length !== queue.length) {
    saveLocalArray(STORAGE_KEYS.QUEUE, remaining);
  }
}

function acknowledgeSyncedInserts(table: SyncQueueItem['table'], remoteIds: Set<string>): void {
  if (remoteIds.size === 0) return;
  const queue = getOfflineQueue();
  // Only acknowledge 'insert' actions when confirmed present on server.
  // Never acknowledge 'update' just because ID is in remoteIds (it might be stale on server).
  const remaining = queue.filter(
    (item) => !(item.table === table && item.action === 'insert' && remoteIds.has(item.id))
  );
  if (remaining.length !== queue.length) {
    saveLocalArray(STORAGE_KEYS.QUEUE, remaining);
  }
}

function acknowledgeDeletedRecords(table: SyncQueueItem['table'], remoteIds: Set<string>): void {
  const queue = getOfflineQueue();
  // Acknowledge delete actions when the server confirmed no longer has the record
  const remaining = queue.filter(
    (item) => !(item.table === table && item.action === 'delete' && !remoteIds.has(item.id))
  );
  if (remaining.length !== queue.length) {
    saveLocalArray(STORAGE_KEYS.QUEUE, remaining);
  }
}

// Queue management
export function getOfflineQueue(): SyncQueueItem[] {
  return getLocalArray<SyncQueueItem>(STORAGE_KEYS.QUEUE);
}

function addToQueue(item: Omit<SyncQueueItem, 'timestamp'>) {
  const queue = getOfflineQueue();
  const timestamp = new Date().toISOString();

  if (item.action === 'delete') {
    // If deleted, remove any pending insert/update for this id, and add delete
    const filtered = queue.filter(
      (q) => !(q.table === item.table && q.id === item.id)
    );
    filtered.push({ ...item, timestamp });
    saveLocalArray(STORAGE_KEYS.QUEUE, filtered);
    return;
  }

  // Deduplicate pending inserts and updates for the same record
  const existingIdx = queue.findIndex(
    (q) => q.table === item.table && q.id === item.id
  );
  if (existingIdx >= 0) {
    const existing = queue[existingIdx];
    if (existing.action === 'insert') {
      // Keep action as 'insert' but update payload with newest edits
      queue[existingIdx] = {
        ...existing,
        payload: item.payload,
        timestamp,
      };
    } else {
      // Existing was update; replace with newest update payload
      queue[existingIdx] = {
        ...item,
        timestamp,
      };
    }
  } else {
    queue.push({
      ...item,
      timestamp,
    });
  }
  saveLocalArray(STORAGE_KEYS.QUEUE, queue);
}

export function clearOfflineQueue() {
  saveLocalArray(STORAGE_KEYS.QUEUE, []);
}

// Synchronize queue with Supabase Postgres
async function flushOfflineQueueInternal(): Promise<SyncResult> {
  if (!getIsOnline()) {
    return { synced: 0, failed: 0, reason: 'OFFLINE' };
  }

  const queue = getOfflineQueue();
  if (queue.length === 0) return { synced: 0, failed: 0 };

  let authUserId: string | null = null;
  if (isSupabaseConfigured && supabase) {
    try {
      let { data } = await supabase.auth.getSession();
      if (!data.session) {
        const refreshed = await supabase.auth.refreshSession();
        data = refreshed.data;
      }
      authUserId = data.session?.user?.id || null;
    } catch {
      authUserId = null;
    }
  }

  const remainingQueue: SyncQueueItem[] = [];
  let synced = 0;
  let failed = 0;
  let lastErrorMsg: string | undefined;

  // 1. Sync directly to Supabase via bulk batching (instant, batch-grouped requests)
  const effectiveUserId = authUserId || getActiveUserId();
  if (isSupabaseConfigured && supabase) {
    const client = supabase;
    const tableUpserts: Record<string, { item: SyncQueueItem; payload: Record<string, unknown> }[]> = {
      insulin_logs: [],
      food_logs: [],
      activity_logs: [],
      feel_logs: [],
      glucose_logs: [],
    };
    const deletes: SyncQueueItem[] = [];

    for (const item of queue) {
      if (item.action === 'delete') {
        deletes.push(item);
      } else {
        const rawPayload = (item.payload as Record<string, unknown>) || {};
        const rawUserId = typeof rawPayload.user_id === 'string' ? rawPayload.user_id : '';
        const validUserId = rawUserId.length > 20 && rawUserId.includes('-') && !rawUserId.includes('demo') ? rawUserId : effectiveUserId;
        const payload = {
          ...rawPayload,
          user_id: validUserId,
        };
        if (!tableUpserts[item.table]) tableUpserts[item.table] = [];
        tableUpserts[item.table].push({ item, payload });
      }
    }

    // Process all tables in parallel using batch upsert (1 request per table instead of 70+ requests)
    await Promise.all(
      Object.entries(tableUpserts).map(async ([table, entries]) => {
        if (entries.length === 0) return;
        try {
          const payloads = entries.map((e) => {
            if (table === 'food_logs') {
              const copy = { ...e.payload };
              delete copy.photo_url;
              return copy;
            }
            return e.payload;
          });
          let { error } = await client.from(table).upsert(payloads);
          if (error && table === 'food_logs' && isMissingColumnError(error)) {
            const basePayloads = payloads.map((p) => sanitizeFoodPayload(p));
            const retryRes = await client.from(table).upsert(basePayloads);
            error = retryRes.error;
          }
          if (error) throw error;
          synced += entries.length;
        } catch (e) {
          const msg = (e as { message?: string })?.message || String(e);
          lastErrorMsg = msg;
          console.warn(`Supabase batch sync error on ${table}:`, msg);
          entries.forEach((e) => remainingQueue.push(e.item));
          failed += entries.length;
        }
      })
    );

    // Process deletes
    for (const item of deletes) {
      try {
        const { error } = await client.from(item.table).delete().eq('id', item.id);
        if (error) throw error;
        synced++;
      } catch {
        remainingQueue.push(item);
        failed++;
      }
    }
  } else if (!isSupabaseConfigured || !supabase) {
    // 2. The file-backed endpoint is used for local development without Supabase
    try {
      const res = await fetch('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: queue }),
      });
      if (res.ok) {
        synced = queue.length;
      } else {
        remainingQueue.push(...queue);
        failed = queue.length;
      }
    } catch (error) {
      console.warn('Server fallback sync failed:', error);
      remainingQueue.push(...queue);
      failed = queue.length;
    }
  }

  saveLocalArray(STORAGE_KEYS.QUEUE, remainingQueue);
  return {
    synced,
    failed,
    reason: failed > 0 ? (lastErrorMsg ? 'ERROR' : 'NO_AUTH_SESSION') : undefined,
    errorMessage: lastErrorMsg,
  };
}

let pendingReFlush = false;

export function flushOfflineQueue(): Promise<SyncResult> {
  if (flushPromise) {
    pendingReFlush = true;
    return flushPromise;
  }
  flushPromise = flushOfflineQueueInternal().finally(() => {
    flushPromise = null;
    if (pendingReFlush) {
      pendingReFlush = false;
      flushOfflineQueue().catch(() => {});
    }
  });
  return flushPromise;
}

// Hydrate local cache from Supabase Postgres with two-way sync
export async function hydrateFromSupabase(targetUserId?: string): Promise<boolean> {
  if (typeof window === 'undefined' || !getIsOnline() || !isSupabaseConfigured || !supabase) {
    return false;
  }

  try {
    let userId = targetUserId;
    if (!userId) {
      let { data } = await supabase.auth.getSession();
      if (!data.session) {
        const refreshed = await supabase.auth.refreshSession();
        data = refreshed.data;
      }
      userId = data.session?.user?.id;
    }
    if (!userId) {
      userId = getActiveUserId();
    }

    const [insulinRes, foodRes, activityRes, feelRes, glucoseRes, profileRes] = await Promise.all([
      supabase.from('insulin_logs').select('*'),
      supabase.from('food_logs').select('id, user_id, log_date, log_time, meal, items, carb_size, carbs_g, protein_g, fiber_g, sugar_g, sodium_mg, calories, note, created_at'),
      supabase.from('activity_logs').select('*'),
      supabase.from('feel_logs').select('*'),
      supabase.from('glucose_logs').select('*'),
      supabase.from('profiles').select('*').limit(5),
    ]);

    const deletedMap = getDeletedIdsMap();
    const queue = getOfflineQueue();
    let anyHydrated = false;

    // 1. Two-way Insulin Sync
    if (!insulinRes.error && Array.isArray(insulinRes.data)) {
      try {
        const rawRemoteInsulin = (insulinRes.data as InsulinLog[]) || [];
        for (const r of rawRemoteInsulin) {
          if (deletedMap[r.id]) {
            executeDirectDelete('insulin_logs', r.id);
          }
        }
        const remoteInsulin = rawRemoteInsulin.filter((r) => !deletedMap[r.id]);
        const remoteInsulinIds = new Set(remoteInsulin.map((r) => r.id));
        const localInsulin = getInsulinLogs().filter((l) => !deletedMap[l.id]);

        const pendingInsulinIds = new Set(
          queue
            .filter((q) => q.table === 'insulin_logs' && (q.action === 'insert' || q.action === 'update'))
            .map((q) => q.id)
        );

        const unuploadedInsulin = localInsulin
          .filter((l) => pendingInsulinIds.has(l.id) || !remoteInsulinIds.has(l.id) || !l.user_id || l.user_id !== userId)
          .map((l) => ({ ...l, user_id: userId }));

        let insulinUploadSucceeded = true;
        if (unuploadedInsulin.length > 0) {
          const { error } = await supabase.from('insulin_logs').upsert(unuploadedInsulin);
          if (error) {
            insulinUploadSucceeded = false;
            console.warn('Failed to upsert unuploaded insulin logs:', error.message);
          }
        }
        if (insulinUploadSucceeded && unuploadedInsulin.length > 0) {
          unuploadedInsulin.forEach((record) => remoteInsulinIds.add(record.id));
          acknowledgeUploadedRecords('insulin_logs', new Set(unuploadedInsulin.map((r) => r.id)));
        }
        acknowledgeSyncedInserts('insulin_logs', remoteInsulinIds);
        acknowledgeDeletedRecords('insulin_logs', remoteInsulinIds);
        const mergedInsulin = mergeRecordsById(
          localInsulin.map((record) => ({ ...record, user_id: userId })),
          remoteInsulin,
          pendingInsulinIds
        ).filter((r) => !deletedMap[r.id]);
        saveLocalArray(STORAGE_KEYS.INSULIN, mergedInsulin);
        anyHydrated = true;
      } catch (e) {
        console.warn('Error during insulin hydration:', e);
      }
    } else if (insulinRes.error) {
      console.warn('Supabase insulin query notice:', insulinRes.error.message);
    }

    // 2. Two-way Food Sync
    if (!foodRes.error && Array.isArray(foodRes.data)) {
      try {
        const rawRemoteFood = (foodRes.data as FoodLog[]) || [];
        for (const r of rawRemoteFood) {
          if (deletedMap[r.id]) {
            executeDirectDelete('food_logs', r.id);
          }
        }
        const remoteFood = rawRemoteFood.filter((r) => !deletedMap[r.id]);
        const remoteFoodIds = new Set(remoteFood.map((r) => r.id));
        const localFood = getFoodLogs().filter((l) => !deletedMap[l.id]);

        const pendingFoodIds = new Set(
          queue
            .filter((q) => q.table === 'food_logs' && (q.action === 'insert' || q.action === 'update'))
            .map((q) => q.id)
        );

        const unuploadedFood = localFood
          .filter((l) => pendingFoodIds.has(l.id) || !remoteFoodIds.has(l.id) || !l.user_id || l.user_id !== userId)
          .map((l) => ({ ...l, user_id: userId }));

        const cleanFood = unuploadedFood.map((l) => {
          const copy = { ...l, user_id: userId };
          delete copy.photo_url;
          return copy;
        });

        let foodUploadSucceeded = true;
        if (cleanFood.length > 0) {
          // Batch in chunks of 10 to ensure instant execution without Postgres statement timeout
          for (let i = 0; i < cleanFood.length; i += 10) {
            const chunk = cleanFood.slice(i, i + 10);
            let { error } = await supabase.from('food_logs').upsert(chunk);
            if (error && isMissingColumnError(error)) {
              const baseChunk = chunk.map(sanitizeFoodPayload);
              const retryRes = await supabase.from('food_logs').upsert(baseChunk);
              error = retryRes.error;
            }
            if (error) {
              foodUploadSucceeded = false;
              console.warn('Failed to upsert unuploaded food logs chunk:', error.message);
              break;
            }
          }
        }
        if (foodUploadSucceeded && cleanFood.length > 0) {
          cleanFood.forEach((record) => remoteFoodIds.add(record.id));
          acknowledgeUploadedRecords('food_logs', new Set(cleanFood.map((r) => r.id)));
        }
        acknowledgeSyncedInserts('food_logs', remoteFoodIds);
        acknowledgeDeletedRecords('food_logs', remoteFoodIds);
        const mergedFood = mergeFoodRecords(
          localFood.map((record) => ({ ...record, user_id: userId })),
          remoteFood,
          pendingFoodIds
        ).filter((r) => !deletedMap[r.id]);
        saveLocalArray(STORAGE_KEYS.FOOD, mergedFood);
        anyHydrated = true;
      } catch (e) {
        console.warn('Error during food hydration:', e);
      }
    } else if (foodRes.error) {
      console.warn('Supabase food query notice:', foodRes.error.message);
    }

    // 3. Two-way Activity Sync
    if (!activityRes.error && Array.isArray(activityRes.data)) {
      try {
        const rawRemoteActivity = (activityRes.data as ActivityLog[]) || [];
        for (const r of rawRemoteActivity) {
          if (deletedMap[r.id]) {
            executeDirectDelete('activity_logs', r.id);
          }
        }
        const remoteActivity = rawRemoteActivity.filter((r) => !deletedMap[r.id]);
        const remoteActivityIds = new Set(remoteActivity.map((r) => r.id));
        const localActivity = getActivityLogs().filter((l) => !deletedMap[l.id]);

        const pendingActivityIds = new Set(
          queue
            .filter((q) => q.table === 'activity_logs' && (q.action === 'insert' || q.action === 'update'))
            .map((q) => q.id)
        );

        const unuploadedActivity = localActivity
          .filter((l) => pendingActivityIds.has(l.id) || !remoteActivityIds.has(l.id) || !l.user_id || l.user_id !== userId)
          .map((l) => ({ ...l, user_id: userId }));

        let activityUploadSucceeded = true;
        if (unuploadedActivity.length > 0) {
          const { error } = await supabase.from('activity_logs').upsert(unuploadedActivity);
          if (error) {
            activityUploadSucceeded = false;
            console.warn('Failed to upsert unuploaded activity logs:', error.message);
          }
        }
        if (activityUploadSucceeded && unuploadedActivity.length > 0) {
          unuploadedActivity.forEach((record) => remoteActivityIds.add(record.id));
          acknowledgeUploadedRecords('activity_logs', new Set(unuploadedActivity.map((r) => r.id)));
        }
        acknowledgeSyncedInserts('activity_logs', remoteActivityIds);
        acknowledgeDeletedRecords('activity_logs', remoteActivityIds);
        const mergedActivity = mergeRecordsById(
          localActivity.map((record) => ({ ...record, user_id: userId })),
          remoteActivity,
          pendingActivityIds
        ).filter((r) => !deletedMap[r.id]);
        saveLocalArray(STORAGE_KEYS.ACTIVITY, mergedActivity);
        anyHydrated = true;
      } catch (e) {
        console.warn('Error during activity hydration:', e);
      }
    } else if (activityRes.error) {
      console.warn('Supabase activity query notice:', activityRes.error.message);
    }

    // 4. Two-way Feel Sync
    if (!feelRes.error && Array.isArray(feelRes.data)) {
      try {
        const rawRemoteFeel = (feelRes.data as FeelLog[]) || [];
        for (const r of rawRemoteFeel) {
          if (deletedMap[r.id]) {
            executeDirectDelete('feel_logs', r.id);
          }
        }
        const remoteFeel = rawRemoteFeel.filter((r) => !deletedMap[r.id]);
        const remoteFeelIds = new Set(remoteFeel.map((r) => r.id));
        const localFeel = getFeelLogs().filter((l) => !deletedMap[l.id]);

        const pendingFeelIds = new Set(
          queue
            .filter((q) => q.table === 'feel_logs' && (q.action === 'insert' || q.action === 'update'))
            .map((q) => q.id)
        );

        const unuploadedFeel = localFeel
          .filter((l) => pendingFeelIds.has(l.id) || !remoteFeelIds.has(l.id) || !l.user_id || l.user_id !== userId)
          .map((l) => ({ ...l, user_id: userId }));

        let feelUploadSucceeded = true;
        if (unuploadedFeel.length > 0) {
          const { error } = await supabase.from('feel_logs').upsert(unuploadedFeel);
          if (error) {
            feelUploadSucceeded = false;
            console.warn('Failed to upsert unuploaded feel logs:', error.message);
          }
        }
        if (feelUploadSucceeded && unuploadedFeel.length > 0) {
          unuploadedFeel.forEach((record) => remoteFeelIds.add(record.id));
          acknowledgeUploadedRecords('feel_logs', new Set(unuploadedFeel.map((r) => r.id)));
        }
        acknowledgeSyncedInserts('feel_logs', remoteFeelIds);
        acknowledgeDeletedRecords('feel_logs', remoteFeelIds);
        const mergedFeel = mergeRecordsById(
          localFeel.map((record) => ({ ...record, user_id: userId })),
          remoteFeel,
          pendingFeelIds
        ).filter((r) => !deletedMap[r.id]);
        saveLocalArray(STORAGE_KEYS.FEEL, mergedFeel);
        anyHydrated = true;
      } catch (e) {
        console.warn('Error during feel hydration:', e);
      }
    } else if (feelRes.error) {
      console.warn('Supabase feel query notice:', feelRes.error.message);
    }

    // 5. Two-way Glucose Sync
    if (!glucoseRes.error && Array.isArray(glucoseRes.data)) {
      try {
        const rawRemoteGlucose = (glucoseRes.data as GlucoseLog[]) || [];
        for (const r of rawRemoteGlucose) {
          if (deletedMap[r.id]) {
            executeDirectDelete('glucose_logs', r.id);
          }
        }
        const remoteGlucose = rawRemoteGlucose.filter((r) => !deletedMap[r.id]);
        const remoteGlucoseIds = new Set(remoteGlucose.map((r) => r.id));
        const localGlucose = getGlucoseLogs().filter((l) => !deletedMap[l.id]);

        const pendingGlucoseIds = new Set(
          queue
            .filter((q) => q.table === 'glucose_logs' && (q.action === 'insert' || q.action === 'update'))
            .map((q) => q.id)
        );

        const unuploadedGlucose = localGlucose
          .filter((l) => pendingGlucoseIds.has(l.id) || !remoteGlucoseIds.has(l.id) || !l.user_id || l.user_id !== userId)
          .map((l) => ({ ...l, user_id: userId }));

        let glucoseUploadSucceeded = true;
        if (unuploadedGlucose.length > 0) {
          const { error } = await supabase.from('glucose_logs').upsert(unuploadedGlucose);
          if (error) {
            glucoseUploadSucceeded = false;
            console.warn('Failed to upsert unuploaded glucose logs:', error.message);
          }
        }
        if (glucoseUploadSucceeded && unuploadedGlucose.length > 0) {
          unuploadedGlucose.forEach((record) => remoteGlucoseIds.add(record.id));
          acknowledgeUploadedRecords('glucose_logs', new Set(unuploadedGlucose.map((r) => r.id)));
        }
        acknowledgeSyncedInserts('glucose_logs', remoteGlucoseIds);
        acknowledgeDeletedRecords('glucose_logs', remoteGlucoseIds);
        const mergedGlucose = mergeRecordsById(
          localGlucose.map((record) => ({ ...record, user_id: userId })),
          remoteGlucose,
          pendingGlucoseIds
        ).filter((r) => !deletedMap[r.id]);
        saveLocalArray(STORAGE_KEYS.GLUCOSE, mergedGlucose);
        anyHydrated = true;
      } catch (e) {
        console.warn('Error during glucose hydration:', e);
      }
    } else if (glucoseRes.error) {
      console.warn('Supabase glucose query notice:', glucoseRes.error.message);
    }

    // 6. Profiles & Settings Sync
    if (!profileRes.error && Array.isArray(profileRes.data) && profileRes.data.length > 0) {
      try {
        const remoteProfile =
          profileRes.data.find((p) => p.id === userId) || profileRes.data[0];

        if (remoteProfile) {
          const localSettings = getSettings();
          const remoteSettingsData = (remoteProfile.settings as Partial<UserSettings>) || {};

          const extracted: Partial<UserSettings> = {
            ...remoteSettingsData,
          };

          if (remoteProfile.display_name) extracted.display_name = remoteProfile.display_name;
          if (remoteProfile.height_cm) extracted.height_cm = Number(remoteProfile.height_cm);
          if (remoteProfile.weight_kg) extracted.weight_kg = Number(remoteProfile.weight_kg);
          if (remoteProfile.morning_regular_default !== undefined && remoteProfile.morning_regular_default !== null) {
            extracted.morning_regular_units = Number(remoteProfile.morning_regular_default);
          }
          if (remoteProfile.night_30_70_default !== undefined && remoteProfile.night_30_70_default !== null) {
            extracted.night_30_70_units = Number(remoteProfile.night_30_70_default);
          }
          if (remoteProfile.doctor_name !== undefined) extracted.doctor_name = remoteProfile.doctor_name;
          if (remoteProfile.clinic_name !== undefined) extracted.clinic_name = remoteProfile.clinic_name;
          if (remoteProfile.doctor_phone !== undefined) extracted.doctor_phone = remoteProfile.doctor_phone;
          if (remoteProfile.emergency_contact_phone !== undefined) extracted.emergency_contact_phone = remoteProfile.emergency_contact_phone;
          if (remoteProfile.residence_area !== undefined) extracted.residence_area = remoteProfile.residence_area;
          if (remoteProfile.native_location !== undefined) extracted.native_location = remoteProfile.native_location;
          if (remoteProfile.lifestyle_note !== undefined) extracted.lifestyle_note = remoteProfile.lifestyle_note;
          if (remoteProfile.city !== undefined) extracted.city = remoteProfile.city;
          if (remoteProfile.age !== undefined) extracted.age = Number(remoteProfile.age);
          if (remoteProfile.gender !== undefined) extracted.gender = remoteProfile.gender;
          if (Array.isArray(remoteProfile.food_chips)) {
            extracted.food_chips = remoteProfile.food_chips;
          }

          const merged: UserSettings = {
            ...localSettings,
            ...extracted,
          };

          localStorage.setItem(STORAGE_KEYS.SETTINGS, JSON.stringify(merged));
          anyHydrated = true;
        }
      } catch (profileErr) {
        console.warn('Error during profile settings hydration:', profileErr);
      }
    }

    // Auto-run semantic deduplication so any cloud duplicates are instantly cleaned
    try {
      deduplicateLogs();
    } catch (dedupeErr) {
      console.warn('Auto-deduplication notice during hydration:', dedupeErr);
    }

    window.dispatchEvent(new CustomEvent('t1d-data-updated'));
    return anyHydrated;
  } catch (err) {
    console.warn('Error hydrating from Supabase:', err);
    return false;
  }
}

// Hydrate local cache from Server Database / Supabase on load
export async function hydrateFromServerDatabase(): Promise<boolean> {
  if (typeof window === 'undefined' || !getIsOnline()) return false;

  // 1. First priority: hydrate from Supabase
  if (isSupabaseConfigured && supabase) {
    const supabaseHydrated = await hydrateFromSupabase();
    if (supabaseHydrated) return true;
  }

  if (isSupabaseConfigured) {
    return false;
  }

  // 2. Fallback to /api/logs
  try {
    const res = await fetch('/api/logs');
    if (!res.ok) return false;
    const json = await res.json();
    if (!json.success || !json.data) return false;

    const db = json.data;
    const queue = getOfflineQueue();
    const pendingInsulinIds = new Set(queue.filter((q) => q.table === 'insulin_logs').map((q) => q.id));
    const pendingFoodIds = new Set(queue.filter((q) => q.table === 'food_logs').map((q) => q.id));
    const pendingActivityIds = new Set(queue.filter((q) => q.table === 'activity_logs').map((q) => q.id));
    const pendingFeelIds = new Set(queue.filter((q) => q.table === 'feel_logs').map((q) => q.id));
    const pendingGlucoseIds = new Set(queue.filter((q) => q.table === 'glucose_logs').map((q) => q.id));

    if (Array.isArray(db.insulin_logs) && db.insulin_logs.length > 0) {
      saveLocalArray(STORAGE_KEYS.INSULIN, mergeRecordsById(getInsulinLogs(), db.insulin_logs, pendingInsulinIds));
    }
    if (Array.isArray(db.food_logs) && db.food_logs.length > 0) {
      saveLocalArray(STORAGE_KEYS.FOOD, mergeFoodRecords(getFoodLogs(), db.food_logs, pendingFoodIds));
    }
    if (Array.isArray(db.activity_logs) && db.activity_logs.length > 0) {
      saveLocalArray(STORAGE_KEYS.ACTIVITY, mergeRecordsById(getActivityLogs(), db.activity_logs, pendingActivityIds));
    }
    if (Array.isArray(db.feel_logs) && db.feel_logs.length > 0) {
      saveLocalArray(STORAGE_KEYS.FEEL, mergeRecordsById(getFeelLogs(), db.feel_logs, pendingFeelIds));
    }
    if (Array.isArray(db.glucose_logs) && db.glucose_logs.length > 0) {
      saveLocalArray(STORAGE_KEYS.GLUCOSE, mergeRecordsById(getGlucoseLogs(), db.glucose_logs, pendingGlucoseIds));
    }
    return true;
  } catch (err) {
    console.warn('Error hydrating from server database:', err);
    return false;
  }
}

// REALTIME SUPABASE CHANGE SUBSCRIPTION
// Listens for instant cross-device updates across insulin, food, feel, activity, and glucose logs
let realtimeChannel: ReturnType<NonNullable<typeof supabase>['channel']> | null = null;

export function initSupabaseRealtime(userId?: string): () => void {
  if (typeof window === 'undefined' || !isSupabaseConfigured || !supabase) {
    return () => {};
  }

  // Avoid duplicate channels
  if (realtimeChannel) {
    try {
      supabase.removeChannel(realtimeChannel);
    } catch {
      // ignore
    }
    realtimeChannel = null;
  }

  try {
    const channelName = `t1d-sync-live-${userId || 'active'}-${Date.now()}`;
    const handleRemoteChange = () => {
      hydrateFromSupabase(userId).catch(() => {});
    };

    realtimeChannel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'insulin_logs' }, handleRemoteChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'food_logs' }, handleRemoteChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'activity_logs' }, handleRemoteChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'feel_logs' }, handleRemoteChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'glucose_logs' }, handleRemoteChange)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, handleRemoteChange)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          console.log('T1D Realtime live sync active on Supabase');
        }
      });

    return () => {
      if (realtimeChannel && supabase) {
        supabase.removeChannel(realtimeChannel);
        realtimeChannel = null;
      }
    };
  } catch (err) {
    console.warn('Realtime subscription init error:', err);
    return () => {};
  }
}

// INSULIN LOGS
export function getInsulinLogs(): InsulinLog[] {
  return getLocalArray<InsulinLog>(STORAGE_KEYS.INSULIN);
}

export function saveInsulinLog(
  log: Omit<InsulinLog, 'id' | 'created_at' | 'user_id'> & { id?: string; user_id?: string }
): InsulinLog {
  const existing = getInsulinLogs();
  const isScheduledType =
    log.insulin_type === 'morning_regular' ||
    log.insulin_type === 'afternoon_regular' ||
    log.insulin_type === 'night_30_70';

  let targetId = log.id;
  // If no ID is provided, check if a scheduled dose of this type already exists for this date to prevent duplicate creation
  if (!targetId && isScheduledType) {
    const existingSame = existing.find(
      (item) => item.log_date === log.log_date && item.insulin_type === log.insulin_type
    );
    if (existingSame) {
      targetId = existingSame.id;
    }
  }

  const id = targetId || crypto.randomUUID();
  const userId = log.user_id && log.user_id !== 'user-1' ? log.user_id : getActiveUserId();
  const index = existing.findIndex((item) => item.id === id);
  const existingCreatedAt = index >= 0 ? existing[index].created_at : undefined;
  const fullLog: InsulinLog = {
    ...log,
    id,
    user_id: userId,
    created_at: existingCreatedAt || new Date().toISOString(),
  };

  if (index >= 0) existing[index] = fullLog;
  else existing.push(fullLog);
  saveLocalArray(STORAGE_KEYS.INSULIN, existing);
  addToQueue({ id, table: 'insulin_logs', action: index >= 0 ? 'update' : 'insert', payload: fullLog });
  void persistLogDirectly('insulin_logs', fullLog, index >= 0 ? 'update' : 'insert');
  return fullLog;
}

export function deleteInsulinLog(id: string): void {
  const existing = getInsulinLogs().filter((item) => item.id !== id);
  saveLocalArray(STORAGE_KEYS.INSULIN, existing);
  markIdAsDeleted(id, 'insulin_logs');
  addToQueue({ id, table: 'insulin_logs', action: 'delete', payload: { id } });
  void deleteLogDirectly('insulin_logs', id);
}

// FOOD LOGS
export function getFoodLogs(): FoodLog[] {
  return getLocalArray<FoodLog>(STORAGE_KEYS.FOOD);
}

export function saveFoodLog(
  log: Omit<FoodLog, 'id' | 'created_at' | 'user_id'> & { id?: string; user_id?: string }
): FoodLog {
  const existing = getFoodLogs();
  const isPrimaryMeal = log.meal === 'breakfast' || log.meal === 'lunch' || log.meal === 'dinner';

  let targetId = log.id;
  // If no ID is provided and this is a primary meal slot, update the existing slot for this date to prevent duplicate meals
  if (!targetId && isPrimaryMeal) {
    const existingSame = existing.find(
      (item) => item.log_date === log.log_date && item.meal === log.meal
    );
    if (existingSame) {
      targetId = existingSame.id;
    }
  }

  const id = targetId || crypto.randomUUID();
  const userId = log.user_id && log.user_id !== 'user-1' ? log.user_id : getActiveUserId();
  const index = existing.findIndex((item) => item.id === id);
  const existingCreatedAt = index >= 0 ? existing[index].created_at : undefined;
  const fullLog: FoodLog = {
    ...log,
    id,
    user_id: userId,
    created_at: existingCreatedAt || new Date().toISOString(),
  };

  if (index >= 0) existing[index] = fullLog;
  else existing.push(fullLog);
  saveLocalArray(STORAGE_KEYS.FOOD, existing);
  addToQueue({ id, table: 'food_logs', action: index >= 0 ? 'update' : 'insert', payload: fullLog });
  void persistLogDirectly('food_logs', fullLog, index >= 0 ? 'update' : 'insert');
  return fullLog;
}

export function deleteFoodLog(id: string): void {
  const existing = getFoodLogs().filter((item) => item.id !== id);
  saveLocalArray(STORAGE_KEYS.FOOD, existing);
  markIdAsDeleted(id, 'food_logs');
  addToQueue({ id, table: 'food_logs', action: 'delete', payload: { id } });
  void deleteLogDirectly('food_logs', id);
}

// ACTIVITY LOGS
export function getActivityLogs(): ActivityLog[] {
  return getLocalArray<ActivityLog>(STORAGE_KEYS.ACTIVITY);
}

export function saveActivityLog(
  log: Omit<ActivityLog, 'id' | 'created_at' | 'user_id'> & { id?: string; user_id?: string }
): ActivityLog {
  const existing = getActivityLogs();
  const id = log.id || crypto.randomUUID();
  const userId = log.user_id && log.user_id !== 'user-1' ? log.user_id : getActiveUserId();
  const index = existing.findIndex((item) => item.id === id);
  const existingCreatedAt = index >= 0 ? existing[index].created_at : undefined;
  const fullLog: ActivityLog = {
    ...log,
    id,
    user_id: userId,
    created_at: existingCreatedAt || new Date().toISOString(),
  };

  if (index >= 0) existing[index] = fullLog;
  else existing.push(fullLog);
  saveLocalArray(STORAGE_KEYS.ACTIVITY, existing);
  addToQueue({ id, table: 'activity_logs', action: index >= 0 ? 'update' : 'insert', payload: fullLog });
  void persistLogDirectly('activity_logs', fullLog, index >= 0 ? 'update' : 'insert');
  return fullLog;
}

export function deleteActivityLog(id: string): void {
  const existing = getActivityLogs().filter((item) => item.id !== id);
  saveLocalArray(STORAGE_KEYS.ACTIVITY, existing);
  markIdAsDeleted(id, 'activity_logs');
  addToQueue({ id, table: 'activity_logs', action: 'delete', payload: { id } });
  void deleteLogDirectly('activity_logs', id);
}

// FEEL LOGS
export function getFeelLogs(): FeelLog[] {
  return getLocalArray<FeelLog>(STORAGE_KEYS.FEEL);
}

export function saveFeelLog(
  log: Omit<FeelLog, 'id' | 'created_at' | 'user_id'> & { id?: string; user_id?: string }
): FeelLog {
  const existing = getFeelLogs();
  const id = log.id || crypto.randomUUID();
  const userId = log.user_id && log.user_id !== 'user-1' ? log.user_id : getActiveUserId();
  const index = existing.findIndex((item) => item.id === id);
  const existingCreatedAt = index >= 0 ? existing[index].created_at : undefined;
  const fullLog: FeelLog = {
    ...log,
    id,
    user_id: userId,
    created_at: existingCreatedAt || new Date().toISOString(),
  };

  if (index >= 0) existing[index] = fullLog;
  else existing.push(fullLog);
  saveLocalArray(STORAGE_KEYS.FEEL, existing);
  addToQueue({ id, table: 'feel_logs', action: index >= 0 ? 'update' : 'insert', payload: fullLog });
  void persistLogDirectly('feel_logs', fullLog, index >= 0 ? 'update' : 'insert');
  return fullLog;
}

export function deleteFeelLog(id: string): void {
  const existing = getFeelLogs().filter((item) => item.id !== id);
  saveLocalArray(STORAGE_KEYS.FEEL, existing);
  markIdAsDeleted(id, 'feel_logs');
  addToQueue({ id, table: 'feel_logs', action: 'delete', payload: { id } });
  void deleteLogDirectly('feel_logs', id);
}

// GLUCOSE LOGS (Nullable/Optional everywhere)
export function getGlucoseLogs(): GlucoseLog[] {
  return getLocalArray<GlucoseLog>(STORAGE_KEYS.GLUCOSE);
}

export function saveGlucoseLog(
  log: Omit<GlucoseLog, 'id' | 'created_at' | 'user_id'> & { id?: string; user_id?: string }
): GlucoseLog {
  const existing = getGlucoseLogs();
  const id = log.id || crypto.randomUUID();
  const userId = log.user_id && log.user_id !== 'user-1' ? log.user_id : getActiveUserId();
  const index = existing.findIndex((item) => item.id === id);
  const existingCreatedAt = index >= 0 ? existing[index].created_at : undefined;
  const fullLog: GlucoseLog = {
    ...log,
    id,
    user_id: userId,
    created_at: existingCreatedAt || new Date().toISOString(),
  };

  if (index >= 0) existing[index] = fullLog;
  else existing.push(fullLog);
  saveLocalArray(STORAGE_KEYS.GLUCOSE, existing);
  addToQueue({ id, table: 'glucose_logs', action: index >= 0 ? 'update' : 'insert', payload: fullLog });
  void persistLogDirectly('glucose_logs', fullLog, index >= 0 ? 'update' : 'insert');
  return fullLog;
}

export function deleteGlucoseLog(id: string): void {
  const existing = getGlucoseLogs().filter((item) => item.id !== id);
  saveLocalArray(STORAGE_KEYS.GLUCOSE, existing);
  markIdAsDeleted(id, 'glucose_logs');
  addToQueue({ id, table: 'glucose_logs', action: 'delete', payload: { id } });
  void deleteLogDirectly('glucose_logs', id);
}

// MERGED CHRONOLOGICAL FEED
export function getUnifiedLogsForDate(dateStr: string): UnifiedLogItem[] {
  const rawInsulin = getInsulinLogs().filter((l) => l.log_date === dateStr);
  const rawFood = getFoodLogs().filter((l) => l.log_date === dateStr);
  const rawActivity = getActivityLogs().filter((l) => l.log_date === dateStr);
  const rawFeel = getFeelLogs().filter((l) => l.log_date === dateStr);
  const rawGlucose = getGlucoseLogs().filter((l) => l.log_date === dateStr);

  // Apply semantic deduplication so timeline feed and metrics are never doubled
  const { cleaned: insulin } = deduplicateInsulinRecords(rawInsulin);
  const { cleaned: food } = deduplicateFoodRecords(rawFood);
  const { cleaned: activity } = deduplicateActivityRecords(rawActivity);
  const { cleaned: feel } = deduplicateFeelRecords(rawFeel);
  const { cleaned: glucose } = deduplicateGlucoseRecords(rawGlucose);

  const unified: UnifiedLogItem[] = [];

  insulin.forEach((l) =>
    unified.push({
      id: l.id,
      category: 'insulin',
      user_id: l.user_id,
      log_date: l.log_date,
      log_time: l.log_time,
      created_at: l.created_at,
      insulin: l,
    })
  );

  food.forEach((l) =>
    unified.push({
      id: l.id,
      category: 'food',
      user_id: l.user_id,
      log_date: l.log_date,
      log_time: l.log_time,
      created_at: l.created_at,
      food: l,
    })
  );

  activity.forEach((l) =>
    unified.push({
      id: l.id,
      category: 'activity',
      user_id: l.user_id,
      log_date: l.log_date,
      log_time: l.log_time,
      created_at: l.created_at,
      activity: l,
    })
  );

  feel.forEach((l) =>
    unified.push({
      id: l.id,
      category: 'feel',
      user_id: l.user_id,
      log_date: l.log_date,
      log_time: l.log_time,
      created_at: l.created_at,
      feel: l,
    })
  );

  glucose.forEach((l) =>
    unified.push({
      id: l.id,
      category: 'glucose',
      user_id: l.user_id,
      log_date: l.log_date,
      log_time: l.log_time,
      created_at: l.created_at,
      glucose: l,
    })
  );

  // Sort chronologically by log_time ascending
  return unified.sort((a, b) => a.log_time.localeCompare(b.log_time));
}

// Get all unique dates with logs (for streak calculation)
export function getAllLoggedDates(): string[] {
  const dates = new Set<string>();
  getInsulinLogs().forEach((l) => dates.add(l.log_date));
  getFoodLogs().forEach((l) => dates.add(l.log_date));
  getActivityLogs().forEach((l) => dates.add(l.log_date));
  getFeelLogs().forEach((l) => dates.add(l.log_date));
  getGlucoseLogs().forEach((l) => dates.add(l.log_date));
  return Array.from(dates);
}

export interface DeduplicateResult {
  insulin: number;
  food: number;
  activity: number;
  feel: number;
  glucose: number;
  total: number;
}

// Clean duplicate logs across local storage and cloud database
export function deduplicateLogs(): DeduplicateResult {
  const result: DeduplicateResult = {
    insulin: 0,
    food: 0,
    activity: 0,
    feel: 0,
    glucose: 0,
    total: 0,
  };

  // 1. Insulin Deduplication
  const insulins = getInsulinLogs();
  const { cleaned: cleanedInsulin, deletedIds: delInsulin } = deduplicateInsulinRecords(insulins);
  if (delInsulin.length > 0) {
    saveLocalArray(STORAGE_KEYS.INSULIN, cleanedInsulin);
    for (const id of delInsulin) {
      markIdAsDeleted(id, 'insulin_logs');
      addToQueue({ id, table: 'insulin_logs', action: 'delete', payload: { id } });
      void executeDirectDelete('insulin_logs', id);
    }
    result.insulin = delInsulin.length;
  }

  // 2. Food Deduplication
  const foods = getFoodLogs();
  const { cleaned: cleanedFood, deletedIds: delFood } = deduplicateFoodRecords(foods);
  if (delFood.length > 0) {
    saveLocalArray(STORAGE_KEYS.FOOD, cleanedFood);
    for (const id of delFood) {
      markIdAsDeleted(id, 'food_logs');
      addToQueue({ id, table: 'food_logs', action: 'delete', payload: { id } });
      void executeDirectDelete('food_logs', id);
    }
    result.food = delFood.length;
  }

  // 3. Activity Deduplication
  const activities = getActivityLogs();
  const { cleaned: cleanedAct, deletedIds: delAct } = deduplicateActivityRecords(activities);
  if (delAct.length > 0) {
    saveLocalArray(STORAGE_KEYS.ACTIVITY, cleanedAct);
    for (const id of delAct) {
      markIdAsDeleted(id, 'activity_logs');
      addToQueue({ id, table: 'activity_logs', action: 'delete', payload: { id } });
      void executeDirectDelete('activity_logs', id);
    }
    result.activity = delAct.length;
  }

  // 4. Feel Deduplication
  const feels = getFeelLogs();
  const { cleaned: cleanedFeel, deletedIds: delFeel } = deduplicateFeelRecords(feels);
  if (delFeel.length > 0) {
    saveLocalArray(STORAGE_KEYS.FEEL, cleanedFeel);
    for (const id of delFeel) {
      markIdAsDeleted(id, 'feel_logs');
      addToQueue({ id, table: 'feel_logs', action: 'delete', payload: { id } });
      void executeDirectDelete('feel_logs', id);
    }
    result.feel = delFeel.length;
  }

  // 5. Glucose Deduplication
  const glucoses = getGlucoseLogs();
  const { cleaned: cleanedGlucose, deletedIds: delGlucose } = deduplicateGlucoseRecords(glucoses);
  if (delGlucose.length > 0) {
    saveLocalArray(STORAGE_KEYS.GLUCOSE, cleanedGlucose);
    for (const id of delGlucose) {
      markIdAsDeleted(id, 'glucose_logs');
      addToQueue({ id, table: 'glucose_logs', action: 'delete', payload: { id } });
      void executeDirectDelete('glucose_logs', id);
    }
    result.glucose = delGlucose.length;
  }

  result.total = result.insulin + result.food + result.activity + result.feel + result.glucose;
  return result;
}

// Reset / Clear all data
// Force push all local records directly into the Supabase database
export async function pushAllLocalLogsToDatabase(): Promise<{ success: boolean; count: number; error?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, count: 0, error: 'Database is not configured.' };
  }
  const client = supabase;
  const userId = (await getCloudAuthUserId()) || getActiveUserId();
  try {
    const insulin = getInsulinLogs().map((l) => ({ ...l, user_id: userId }));
    const food = getFoodLogs().map((l) => ({ ...l, user_id: userId }));
    const activity = getActivityLogs().map((l) => ({ ...l, user_id: userId }));
    const feel = getFeelLogs().map((l) => ({ ...l, user_id: userId }));
    const glucose = getGlucoseLogs().map((l) => ({ ...l, user_id: userId }));

    saveLocalArray(STORAGE_KEYS.INSULIN, insulin);
    saveLocalArray(STORAGE_KEYS.FOOD, food);
    saveLocalArray(STORAGE_KEYS.ACTIVITY, activity);
    saveLocalArray(STORAGE_KEYS.FEEL, feel);
    saveLocalArray(STORAGE_KEYS.GLUCOSE, glucose);

    let count = 0;
    const promises: Promise<void>[] = [];

    // Also persist profile & settings to Supabase
    promises.push((async () => {
      try {
        await syncSettingsToSupabase();
      } catch (err) {
        console.warn('Profile sync in pushAllLocalLogsToDatabase notice:', err);
      }
    })());

    if (insulin.length > 0) {
      promises.push((async () => {
        const { error } = await client.from('insulin_logs').upsert(insulin);
        if (error) throw error;
        count += insulin.length;
      })());
    }
    if (food.length > 0) {
      promises.push((async () => {
        const cleanFood = food.map((f) => {
          const copy = { ...f };
          delete copy.photo_url;
          return copy;
        });
        for (let i = 0; i < cleanFood.length; i += 10) {
          const chunk = cleanFood.slice(i, i + 10);
          let { error } = await client.from('food_logs').upsert(chunk);
          if (error && isMissingColumnError(error)) {
            const sanitized = chunk.map((c) => sanitizeFoodPayload(c as Record<string, unknown>));
            const retryRes = await client.from('food_logs').upsert(sanitized);
            error = retryRes.error;
          }
          if (error) throw error;
        }
        count += cleanFood.length;
      })());
    }
    if (activity.length > 0) {
      promises.push((async () => {
        const { error } = await client.from('activity_logs').upsert(activity);
        if (error) throw error;
        count += activity.length;
      })());
    }
    if (feel.length > 0) {
      promises.push((async () => {
        const { error } = await client.from('feel_logs').upsert(feel);
        if (error) throw error;
        count += feel.length;
      })());
    }
    if (glucose.length > 0) {
      promises.push((async () => {
        const { error } = await client.from('glucose_logs').upsert(glucose);
        if (error) throw error;
        count += glucose.length;
      })());
    }

    await Promise.all(promises);
    clearOfflineQueue();
    return { success: true, count };
  } catch (err) {
    const msg = (err as Error)?.message || String(err);
    console.error('pushAllLocalLogsToDatabase error:', msg);
    return { success: false, count: 0, error: msg };
  }
}

export function clearAllLocalData(): void {
  if (typeof window === 'undefined') return;
  memoryLogs.insulin = [];
  memoryLogs.food = [];
  memoryLogs.activity = [];
  memoryLogs.feel = [];
  memoryLogs.glucose = [];
  localStorage.removeItem(STORAGE_KEYS.INSULIN);
  localStorage.removeItem(STORAGE_KEYS.FOOD);
  localStorage.removeItem(STORAGE_KEYS.ACTIVITY);
  localStorage.removeItem(STORAGE_KEYS.FEEL);
  localStorage.removeItem(STORAGE_KEYS.GLUCOSE);
  localStorage.removeItem(STORAGE_KEYS.QUEUE);
  localStorage.removeItem(STORAGE_KEYS.DISMISSED_GLUCOSE_PROMPT);
  localStorage.removeItem(STORAGE_KEYS.DELETED_IDS);
}

// Completely refresh device storage with clean authoritative data from Supabase
export async function restoreFromSupabase(): Promise<{ success: boolean; count: number; error?: string }> {
  if (!isSupabaseConfigured || !supabase) {
    return { success: false, count: 0, error: 'Database is not configured.' };
  }
  clearAllLocalData();
  const hydrated = await hydrateFromSupabase();
  const count =
    getInsulinLogs().length +
    getFoodLogs().length +
    getActivityLogs().length +
    getFeelLogs().length +
    getGlucoseLogs().length;
  return { success: hydrated, count };
}

// DEMO DATA SEEDER
// Populates 14 days of realistic Bangalore PG student data
export function seedRealisticPGData(): void {
  clearAllLocalData();
  const userId = getActiveUserId();

  const insulinList: InsulinLog[] = [];
  const foodList: FoodLog[] = [];
  const activityList: ActivityLog[] = [];
  const feelList: FeelLog[] = [];
  const glucoseList: GlucoseLog[] = [];

  const today = getTodayIST();
  const [ty, tm, td] = today.split('-').map(Number);
  const baseDate = new Date(Date.UTC(ty, tm - 1, td));

  // Loop back 14 days
  for (let i = 13; i >= 0; i--) {
    const curDate = new Date(baseDate.getTime() - i * 24 * 60 * 60 * 1000);
    const dateStr = curDate.toISOString().slice(0, 10);
    const isToday = i === 0;

    // 1. Morning Insulin (Regular 20U at 07:45 or 08:00)
    // On today, let's leave night insulin pending so user can interact!
    insulinList.push({
      id: deterministicUUID(`seed-insulin-morning-${dateStr}`),
      user_id: userId,
      log_date: dateStr,
      log_time: '07:50',
      insulin_type: 'morning_regular',
      units: 20,
      taken: true,
      note: 'Before breakfast',
    });

    if (!isToday) {
      // Night Insulin (30/70 25U at 20:30)
      insulinList.push({
        id: deterministicUUID(`seed-insulin-night-${dateStr}`),
        user_id: userId,
        log_date: dateStr,
        log_time: '20:30',
        insulin_type: 'night_30_70',
        units: 25,
        taken: true,
        note: 'Before PG dinner',
      });
    }

    // 2. Breakfast (08:15)
    const breakfastItems = i % 2 === 0 ? '3 idly, sambar' : '2 dosa, coconut chutney';
    const breakfastCarbSize = 'medium' as const;
    const breakfastNutrients = estimateNutrientsFromItems(breakfastItems, breakfastCarbSize);
    foodList.push({
      id: deterministicUUID(`seed-food-breakfast-${dateStr}`),
      user_id: userId,
      log_date: dateStr,
      log_time: '08:15',
      meal: 'breakfast',
      items: breakfastItems,
      carb_size: breakfastCarbSize,
      note: 'PG mess breakfast',
      ...breakfastNutrients,
    });

    // 3. Morning Run (5-10 km) on most days (day 1, 2, 4, 5, 7, 8, 10, 11, 13)
    if (i % 3 !== 0) {
      activityList.push({
        id: deterministicUUID(`seed-activity-run-${dateStr}`),
        user_id: userId,
        log_date: dateStr,
        log_time: '06:30',
        activity_type: 'run',
        duration_min: 45,
        intensity: 'moderate',
        note: 'Morning run around Koramangala park (6.5 km)',
      });
    }

    // 4. Lunch scenario variations
    if (i === 3 || i === 9) {
      // Skipped or severely delayed lunch scenario!
      // Day 3: Skipped lunch completely -> Low feel at 15:00
      if (i === 3) {
        feelList.push({
          id: deterministicUUID(`seed-feel-lunch-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '15:15',
          feel: 'low',
          symptoms: ['shaky', 'sweaty', 'hungry', 'dizzy'],
          note: 'Forgot lunch due to lab session; felt shaking in class',
        });
        // Occasional paired glucose reading on low feel
        glucoseList.push({
          id: deterministicUUID(`seed-glucose-lunch-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '15:20',
          reading_mgdl: 58,
          context: 'other',
          note: 'Checked on friend meter; drank juice',
        });
      } else {
        // Day 9: Delayed lunch after 2pm (at 14:30)
        const lateLunchItems = 'rice with dal, curd';
        const lateLunchCarb = 'large' as const;
        foodList.push({
          id: deterministicUUID(`seed-food-lunch-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '14:45',
          meal: 'lunch',
          items: lateLunchItems,
          carb_size: lateLunchCarb,
          note: 'Very late lunch after project meeting',
          ...estimateNutrientsFromItems(lateLunchItems, lateLunchCarb),
        });
        feelList.push({
          id: deterministicUUID(`seed-feel-lunch-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '14:15',
          feel: 'slightly_low',
          symptoms: ['hungry', 'fast_heartbeat'],
          note: 'Stomach empty, felt shaky before late lunch',
        });
      }
    } else {
      // Normal lunch time: 13:00 - 13:30
      const isRiceDay = i % 2 === 0;
      const isDosaDay = i % 4 === 1;
      const carbSize = isRiceDay ? 'large' : 'medium';
      const items = isRiceDay
        ? 'rice, sambar, potato fry'
        : isDosaDay
        ? '3 dosa with chutney'
        : '3 chapathi with dal';

      foodList.push({
        id: deterministicUUID(`seed-food-lunch-${dateStr}`),
        user_id: userId,
        log_date: dateStr,
        log_time: '13:15',
        meal: 'lunch',
        items,
        carb_size: carbSize,
        note: 'PG lunch',
        ...estimateNutrientsFromItems(items, carbSize),
      });

      // Afternoon high pattern (3pm - 7pm, e.g. 15:45 to 17:30)
      if (isRiceDay || isDosaDay) {
        feelList.push({
          id: deterministicUUID(`seed-feel-afternoon-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '16:30',
          feel: isRiceDay ? 'high' : 'slightly_high',
          symptoms: isRiceDay
            ? ['thirsty', 'tired', 'frequent_urination']
            : ['thirsty', 'tired'],
          note: 'Heavy afternoon sluggishness & thirst in PG room',
        });

        // Add 2 occasional glucose readings paired with high feels for calibration rule
        if (i === 4) {
          glucoseList.push({
            id: deterministicUUID(`seed-glucose-afternoon-${dateStr}`),
            user_id: userId,
            log_date: dateStr,
            log_time: '16:40',
            reading_mgdl: 265,
            context: 'post_lunch',
            note: 'Tested at local clinic pharmacy',
          });
        } else if (i === 8) {
          glucoseList.push({
            id: deterministicUUID(`seed-glucose-afternoon-${dateStr}`),
            user_id: userId,
            log_date: dateStr,
            log_time: '16:35',
            reading_mgdl: 240,
            context: 'post_lunch',
            note: 'Post lunch high',
          });
        }
      } else {
        // Chapathi day -> feel okay
        feelList.push({
          id: deterministicUUID(`seed-feel-afternoon-${dateStr}`),
          user_id: userId,
          log_date: dateStr,
          log_time: '16:00',
          feel: 'okay',
          symptoms: [],
          note: 'Felt balanced after chapathi lunch',
        });
      }
    }

    // 5. Evening Calisthenics (18:30)
    if (i % 2 === 0) {
      activityList.push({
        id: deterministicUUID(`seed-activity-calisthenics-${dateStr}`),
        user_id: userId,
        log_date: dateStr,
        log_time: '18:30',
        activity_type: 'calisthenics',
        duration_min: 40,
        intensity: 'moderate',
        note: 'Pullups, dips, pushups at PG terrace',
      });
    }

    // 6. Dinner (20:45)
    if (!isToday) {
      const dinnerItems = 'chapathi with veg kurma, egg';
      const dinnerCarb = 'medium' as const;
      foodList.push({
        id: deterministicUUID(`seed-food-dinner-${dateStr}`),
        user_id: userId,
        log_date: dateStr,
        log_time: '20:45',
        meal: 'dinner',
        items: dinnerItems,
        carb_size: dinnerCarb,
        note: 'PG dinner',
        ...estimateNutrientsFromItems(dinnerItems, dinnerCarb),
      });
    }
  }

  saveLocalArray(STORAGE_KEYS.INSULIN, insulinList);
  saveLocalArray(STORAGE_KEYS.FOOD, foodList);
  saveLocalArray(STORAGE_KEYS.ACTIVITY, activityList);
  saveLocalArray(STORAGE_KEYS.FEEL, feelList);
  saveLocalArray(STORAGE_KEYS.GLUCOSE, glucoseList);
}
