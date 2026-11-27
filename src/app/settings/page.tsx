'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  getSettings,
  saveSettings,
  syncSettingsToSupabase,
  DEFAULT_SETTINGS,
  seedRealisticPGData,
  clearAllLocalData,
  clearOfflineQueue,
  flushOfflineQueue,
  getOfflineQueue,
  isUserLoggedIn,
  signOutUser,
  deduplicateLogs,
  pushAllLocalLogsToDatabase,
  restoreFromSupabase,
  hydrateFromSupabase,
} from '@/lib/sync-storage';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { UserSettings, COMMON_FOOD_CHIPS } from '@/types';

const COMMON_TIMEZONES = [
  { value: 'Asia/Kolkata', label: 'Asia/Kolkata (IST · UTC+05:30)' },
  { value: 'Asia/Dubai', label: 'Asia/Dubai (GST · UTC+04:00)' },
  { value: 'Asia/Singapore', label: 'Asia/Singapore (SGT · UTC+08:00)' },
  { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
  { value: 'America/New_York', label: 'America/New_York (EST/EDT)' },
  { value: 'America/Chicago', label: 'America/Chicago (CST/CDT)' },
  { value: 'America/Los_Angeles', label: 'America/Los_Angeles (PST/PDT)' },
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)' },
];

export default function SettingsPage() {
  const router = useRouter();
  const [settings, setSettings] = useState<UserSettings>(DEFAULT_SETTINGS);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [hasCloudSession, setHasCloudSession] = useState(false);
  const [cloudEmail, setCloudEmail] = useState<string | null>(null);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [saveStatusMessage, setSaveStatusMessage] = useState<string | null>(null);
  const [dataMessage, setDataMessage] = useState<string | null>(null);
  const [showDevVault, setShowDevVault] = useState(false);

  // Developer connection form
  const [supabaseUrl, setSupabaseUrl] = useState('');
  const [supabaseKey, setSupabaseKey] = useState('');
  const [savingSupabase, setSavingSupabase] = useState(false);
  const [isSyncingServer, setIsSyncingServer] = useState(false);

  // Quick Food Chips customizer
  const [newFoodChipText, setNewFoodChipText] = useState('');

  // AI Food Estimator settings & test state
  const [testAiStatus, setTestAiStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [testAiMessage, setTestAiMessage] = useState<string | null>(null);
  const [showAiKey, setShowAiKey] = useState(false);

  const handleTestAi = async () => {
    setTestAiStatus('testing');
    setTestAiMessage(null);
    try {
      const prov = settings.ai_provider || 'auto';
      let activeKey = '';
      if (prov === 'groq') activeKey = settings.groq_api_key || '';
      else if (prov === 'gemini') activeKey = settings.gemini_api_key || '';
      else if (prov === 'openai') activeKey = settings.openai_api_key || '';
      else if (prov === 'anthropic') activeKey = settings.anthropic_api_key || '';
      else if (prov === 'openrouter') activeKey = settings.openrouter_api_key || '';
      else if (prov === 'custom') activeKey = settings.custom_ai_api_key || '';
      else {
        // Auto: prioritize provider with an actual key, preferring Gemini/Groq (free tiers)
        activeKey =
          settings.gemini_api_key ||
          settings.groq_api_key ||
          settings.openai_api_key ||
          settings.anthropic_api_key ||
          settings.openrouter_api_key ||
          settings.custom_ai_api_key ||
          '';
      }

      if (prov !== 'auto' && !activeKey) {
        setTestAiStatus('error');
        setTestAiMessage(
          `No API key entered for ${prov.toUpperCase()}. Please paste your ${prov.toUpperCase()} API key below, or switch Preferred AI Provider to "Google Gemini" (where you already have a key entered) or "Auto-Detect".`
        );
        return;
      }

      const startTime = performance.now();
      const res = await fetch('/api/estimate-food-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: '6 Chapathi, 200g semiya / upma',
          mealHint: 'lunch',
          apiKey: activeKey || undefined,
          fallbackGeminiKey: settings.gemini_api_key || undefined,
          fallbackGroqKey: settings.groq_api_key || undefined,
          provider: prov,
          model: settings.ai_model || undefined,
          customBaseUrl: settings.ai_custom_base_url || undefined,
        }),
      });

      const json = await res.json();
      const elapsed = Math.round(performance.now() - startTime);

      if (res.ok && json.success) {
        setTestAiStatus('success');
        setTestAiMessage(
          `Success (${elapsed}ms)! AI verified via ${json.data.providerUsed || 'AI'}: ${json.data.carbs_g}g Carbs, ${json.data.protein_g}g Protein, ${json.data.calories} kcal.`
        );
      } else {
        setTestAiStatus('error');
        setTestAiMessage(json.message || 'AI test request failed.');
      }
    } catch (err) {
      setTestAiStatus('error');
      setTestAiMessage((err as Error).message || 'Connection failed.');
    }
  };

  const handleAddFoodChip = async () => {
    const trimmed = newFoodChipText.trim().toLowerCase();
    if (!trimmed) return;
    const currentChips = Array.isArray(settings.food_chips) && settings.food_chips.length > 0
      ? settings.food_chips
      : COMMON_FOOD_CHIPS;
    if (currentChips.some((c) => c.toLowerCase() === trimmed)) {
      setNewFoodChipText('');
      return;
    }
    const updated = [...currentChips, trimmed];
    handleChange('food_chips', updated);
    const saved = saveSettings({ ...settings, food_chips: updated });
    setNewFoodChipText('');
    await syncSettingsToSupabase(saved);
  };

  const handleRemoveFoodChip = async (chipToRemove: string) => {
    const currentChips = Array.isArray(settings.food_chips) && settings.food_chips.length > 0
      ? settings.food_chips
      : COMMON_FOOD_CHIPS;
    const updated = currentChips.filter((c) => c !== chipToRemove);
    handleChange('food_chips', updated);
    const saved = saveSettings({ ...settings, food_chips: updated });
    await syncSettingsToSupabase(saved);
  };

  const handleResetFoodChips = async () => {
    handleChange('food_chips', COMMON_FOOD_CHIPS);
    const saved = saveSettings({ ...settings, food_chips: COMMON_FOOD_CHIPS });
    await syncSettingsToSupabase(saved);
  };

  useEffect(() => {
    setSettings(getSettings());
    setIsLoggedIn(isUserLoggedIn());
    setPendingQueueCount(getOfflineQueue().length);

    // Fetch latest profile and settings directly from Supabase database
    hydrateFromSupabase()
      .then(() => {
        setSettings(getSettings());
        setPendingQueueCount(getOfflineQueue().length);
      })
      .catch(() => {});

    // Listen for local or realtime changes across tabs and devices
    const handleDataUpdate = () => {
      setSettings(getSettings());
      setPendingQueueCount(getOfflineQueue().length);
    };

    window.addEventListener('t1d-data-updated', handleDataUpdate);
    window.addEventListener('storage', handleDataUpdate);

    if (isSupabaseConfigured && supabase) {
      supabase.auth.getSession().then(({ data }) => {
        if (data.session?.user) {
          setHasCloudSession(true);
          setCloudEmail(data.session.user.email || null);
        } else {
          setHasCloudSession(false);
          setCloudEmail(null);
        }
      });

      const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
        if (session?.user) {
          setHasCloudSession(true);
          setCloudEmail(session.user.email || null);
        } else {
          setHasCloudSession(false);
          setCloudEmail(null);
        }
      });

      return () => {
        window.removeEventListener('t1d-data-updated', handleDataUpdate);
        window.removeEventListener('storage', handleDataUpdate);
        authListener.subscription.unsubscribe();
      };
    }

    return () => {
      window.removeEventListener('t1d-data-updated', handleDataUpdate);
      window.removeEventListener('storage', handleDataUpdate);
    };
  }, []);

  const handleSignOut = async () => {
    if (confirm('Are you sure you want to sign out of Feelog?')) {
      await signOutUser();
      setIsLoggedIn(false);
      setDataMessage('Signed out successfully.');
      setTimeout(() => {
        router.push('/login');
      }, 300);
    }
  };

  const handleChange = (field: keyof UserSettings, value: unknown) => {
    setSettings((prev) => ({ ...prev, [field]: value }));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSavingSettings(true);
    setSaveStatusMessage('Saving to database & device...');
    try {
      const updated = saveSettings(settings);
      const syncRes = await syncSettingsToSupabase(updated);
      if (syncRes.success) {
        setSaveStatusMessage('Saved to database and synchronized across devices!');
      } else {
        setSaveStatusMessage('Saved on device (Cloud database sync notice: ' + (syncRes.error || 'offline') + ')');
      }
    } catch {
      setSaveStatusMessage('Saved locally on device.');
    } finally {
      setIsSavingSettings(false);
      setSavedNotice(true);
      setTimeout(() => {
        setSavedNotice(false);
        setSaveStatusMessage(null);
      }, 3500);
    }
  };

  const handleManualSync = async () => {
    setIsSyncingServer(true);
    setDataMessage(null);
    try {
      await syncSettingsToSupabase(settings);
      const pushRes = await pushAllLocalLogsToDatabase();
      const res = await flushOfflineQueue();
      await hydrateFromSupabase();
      setSettings(getSettings());
      const remaining = getOfflineQueue().length;
      setPendingQueueCount(remaining);

      if (pushRes.success) {
        setDataMessage(`Database synchronized successfully! ${pushRes.count} logs stored directly in cloud database.`);
      } else if (res.failed > 0 || remaining > 0) {
        setDataMessage(
          pushRes.error || res.errorMessage ||
          `Sync incomplete: ${res.synced} processed. Check database permissions or connection.`
        );
      } else {
        setDataMessage(`Sync complete: ${res.synced} pending items processed.`);
      }
    } catch (error) {
      setDataMessage(`Sync failed: ${error instanceof Error ? error.message : 'Unknown error'}.`);
    } finally {
      setIsSyncingServer(false);
    }
    setTimeout(() => setDataMessage(null), 5000);
  };

  const handleForcePushToCloud = async () => {
    setIsSyncingServer(true);
    setDataMessage(null);
    try {
      await syncSettingsToSupabase(settings);
      const pushRes = await pushAllLocalLogsToDatabase();
      await flushOfflineQueue();
      await hydrateFromSupabase();
      setSettings(getSettings());
      setPendingQueueCount(getOfflineQueue().length);
      if (pushRes.success) {
        setDataMessage(`All device logs (${pushRes.count} records) successfully uploaded to your cloud account! Laptop and other devices will now reflect them.`);
      } else {
        setDataMessage(pushRes.error || 'Failed to push logs to cloud.');
      }
    } catch (err) {
      setDataMessage(`Push failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setIsSyncingServer(false);
      setTimeout(() => setDataMessage(null), 5000);
    }
  };

  const handleRestoreFromCloud = async () => {
    if (!confirm('This will refresh this device by downloading all your saved records directly from the cloud database. Any local demo data or un-synced entries will be replaced with cloud records. Proceed?')) {
      return;
    }
    setIsSyncingServer(true);
    setDataMessage(null);
    try {
      const res = await restoreFromSupabase();
      setSettings(getSettings());
      setPendingQueueCount(getOfflineQueue().length);
      if (res.success) {
        setDataMessage(`Device successfully restored from cloud database! ${res.count} records loaded.`);
      } else {
        setDataMessage(res.error || 'Failed to restore from cloud database.');
      }
    } catch (err) {
      setDataMessage(`Restore failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
    } finally {
      setIsSyncingServer(false);
      setTimeout(() => setDataMessage(null), 5000);
    }
  };

  const handleClearPendingQueue = () => {
    clearOfflineQueue();
    setPendingQueueCount(0);
    setDataMessage('Pending sync queue cleared. Local logs remain safe in browser storage.');
    setTimeout(() => setDataMessage(null), 3500);
  };

  const handleSeedDemoData = () => {
    seedRealisticPGData();
    flushOfflineQueue();
    setDataMessage('Loaded 14 days of realistic PG student rhythm logs.');
    setTimeout(() => setDataMessage(null), 4000);
  };

  const handleResetData = () => {
    if (confirm('Are you sure you want to clear all logged diary data? This cannot be undone.')) {
      clearAllLocalData();
      setDataMessage('All local log data cleared.');
      setTimeout(() => setDataMessage(null), 3000);
    }
  };

  const handleDeduplicate = () => {
    const res = deduplicateLogs();
    if (res.total > 0) {
      setDataMessage(
        `Cleaned up ${res.total} duplicate log${res.total > 1 ? 's' : ''} across your food, insulin, and telemetry records.`
      );
    } else {
      setDataMessage('No duplicate entries found. Your logs are completely clean!');
    }
    setTimeout(() => setDataMessage(null), 4000);
  };

  const handleSaveSupabase = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabaseUrl || !supabaseKey) return;
    setSavingSupabase(true);
    try {
      const res = await fetch('/api/supabase-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: supabaseUrl, anonKey: supabaseKey }),
      });
      const data = await res.json();
      if (data.success) {
        setDataMessage('Custom cloud credentials saved! Restarting...');
        setTimeout(() => window.location.reload(), 1500);
      } else {
        alert(data.error || 'Failed to save configuration.');
      }
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setSavingSupabase(false);
    }
  };

  const isSignedInGoogle = Boolean(hasCloudSession);
  const displayEmail = cloudEmail || settings.email;

  return (
    <div className="max-w-[1100px] mx-auto px-4 sm:px-6 lg:px-8 flex flex-col gap-6 pb-12">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 pt-2">
        <div>
          <div className="flex items-center gap-2 text-primary font-label-md text-xs uppercase tracking-wider mb-1 font-bold">
            <span className="material-symbols-outlined text-[1rem]">tune</span>
            <span>Profile, Regimen &amp; Privacy</span>
          </div>
          <h1 className="font-headline-xl text-2xl md:text-3xl text-on-surface font-extrabold tracking-tight">
            Settings &amp; Regimen
          </h1>
          <p className="font-body-md text-sm text-on-surface-variant mt-1 max-w-2xl">
            Customize your insulin brands, default doses, injection timings, city, and clinical contacts.
          </p>
        </div>

        {savedNotice && (
          <div className="px-4 py-1.5 rounded-full bg-primary/20 border border-primary/30 text-primary text-xs font-bold animate-in fade-in flex items-center gap-1.5 self-start md:self-auto">
            <span className="material-symbols-outlined text-sm">check_circle</span>
            <span>{saveStatusMessage || 'Settings saved successfully'}</span>
          </div>
        )}
      </div>

      {dataMessage && (
        <div className="p-3 rounded-2xl bg-primary/10 border border-primary/30 text-primary text-xs font-semibold text-center animate-in fade-in">
          {dataMessage}
        </div>
      )}

      {/* Account & Sync Bar */}
      <div className="rounded-2xl sm:rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-3.5 sm:p-5 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-center gap-3 sm:gap-4">
          <div className="w-10 h-10 sm:w-12 sm:h-12 rounded-full bg-primary/15 border border-primary/30 flex items-center justify-center text-primary font-extrabold text-sm sm:text-base shrink-0">
            {settings.display_name?.slice(0, 2).toUpperCase() || 'AB'}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap">
              <span className="font-headline-sm text-sm sm:text-base text-on-surface font-bold truncate">
                {settings.display_name || 'Abhishek'}
              </span>
              <span className={`px-2 py-0.5 rounded-full text-[0.65rem] font-bold border ${
                isSignedInGoogle
                  ? 'bg-primary-container/20 text-primary border-primary/20'
                  : settings.email
                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/30'
                  : 'bg-surface-container-high text-on-surface-variant border-white/5'
              }`}>
                {isSignedInGoogle
                  ? 'Google Account (Cloud Synced)'
                  : settings.email
                  ? 'Cloud Session Inactive'
                  : 'Guest / Local Mode'}
              </span>
            </div>
            <p className="text-xs text-on-surface-variant mt-0.5 truncate">
              {isSignedInGoogle ? (
                displayEmail
              ) : settings.email ? (
                <span>{settings.email} · Sign in with Google to sync logs to cloud</span>
              ) : (
                <>
                  <span className="hidden sm:inline">Your logs are stored securely in local browser storage.</span>
                  <span className="sm:hidden">Private local storage</span>
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
          <button
            type="button"
            onClick={handleManualSync}
            disabled={isSyncingServer}
            className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-surface-container-high hover:bg-surface-bright text-secondary text-xs font-semibold transition-all border border-secondary/20 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <span className={`material-symbols-outlined text-sm ${isSyncingServer ? 'animate-spin' : ''}`}>sync</span>
            <span className="hidden sm:inline">{isSyncingServer ? 'Syncing...' : 'Sync Now'}</span>
            <span className="sm:hidden">{isSyncingServer ? 'Syncing...' : 'Sync'}</span>
          </button>

          <Link
            href="/login"
            className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-primary text-on-primary font-bold text-xs transition-all shadow-md active:scale-95 flex items-center gap-1.5"
          >
            <span className="material-symbols-outlined text-sm">account_circle</span>
            <span className="hidden sm:inline">{isSignedInGoogle ? 'Account Details' : 'Sign in with Google'}</span>
            <span className="sm:hidden">{isSignedInGoogle ? 'Account' : 'Sign In'}</span>
          </Link>

          {isLoggedIn && (
            <button
              type="button"
              onClick={handleSignOut}
              className="px-3 sm:px-4 py-1.5 sm:py-2 rounded-full bg-error/15 hover:bg-error/25 text-error font-bold text-xs transition-all border border-error/30 flex items-center gap-1.5 cursor-pointer active:scale-95"
              title="Sign out of Feelog"
            >
              <span className="material-symbols-outlined text-sm">logout</span>
              <span className="hidden sm:inline">Sign Out</span>
              <span className="sm:hidden">Logout</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Settings Form */}
      <form onSubmit={handleSave} className="space-y-6">
        {/* SECTION 1: INSULIN BRANDS, UNITS & TIMINGS */}
        <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
          <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-4 border-b border-surface-container-high/40 mb-5">
            <span className="material-symbols-outlined text-primary">vaccines</span>
            <span>Insulin Regimen, Brands &amp; Dose Timings</span>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Morning Dose Box */}
            <div className="p-4 rounded-2xl bg-surface-container-low border border-primary/20 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-primary uppercase tracking-wider flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm">wb_sunny</span>
                  Morning Dose
                </span>
                <span className="text-[0.65rem] text-on-surface-variant font-medium">Basal / Bolus</span>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Insulin Brand / Type</label>
                <input
                  type="text"
                  value={settings.morning_insulin_brand || 'Regular (R)'}
                  onChange={(e) => handleChange('morning_insulin_brand', e.target.value)}
                  placeholder="e.g. Regular (R), Humalog, Actrapid"
                  className="w-full px-3 py-2 rounded-xl bg-surface-container border border-white/10 text-on-surface text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Target Time</label>
                  <input
                    type="time"
                    value={settings.morning_target_time || '08:00'}
                    onChange={(e) => handleChange('morning_target_time', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-primary font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Default Units (U)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settings.morning_regular_units}
                    onChange={(e) => handleChange('morning_regular_units', Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-primary font-bold text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Meal / Context Note</label>
                <input
                  type="text"
                  value={settings.morning_meal_note || 'Before PG breakfast (Idly / Dosa)'}
                  onChange={(e) => handleChange('morning_meal_note', e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl bg-surface-container border border-white/10 text-on-surface-variant text-[11px]"
                />
              </div>
            </div>

            {/* Midday Dose Box (3rd Dose) */}
            <div className="p-4 rounded-2xl bg-surface-container-low border border-tertiary/20 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-tertiary uppercase tracking-wider flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm">restaurant</span>
                  Midday Dose (3rd Dose)
                </span>
                <span className="text-[0.65rem] text-on-surface-variant font-medium">As Needed / Lunch</span>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Insulin Brand / Type</label>
                <input
                  type="text"
                  value={settings.midday_insulin_brand || 'Regular (R)'}
                  onChange={(e) => handleChange('midday_insulin_brand', e.target.value)}
                  placeholder="e.g. Regular (R), Novorapid, Apidra"
                  className="w-full px-3 py-2 rounded-xl bg-surface-container border border-white/10 text-on-surface text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-tertiary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Target Time</label>
                  <input
                    type="time"
                    value={settings.midday_target_time || '13:30'}
                    onChange={(e) => handleChange('midday_target_time', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-tertiary font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Default Units (U)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settings.afternoon_regular_units ?? 10}
                    onChange={(e) => handleChange('afternoon_regular_units', Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-tertiary font-bold text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Meal / Context Note</label>
                <input
                  type="text"
                  value={settings.midday_meal_note || 'Before lunch / based on body condition'}
                  onChange={(e) => handleChange('midday_meal_note', e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl bg-surface-container border border-white/10 text-on-surface-variant text-[11px]"
                />
              </div>
            </div>

            {/* Night Regimen Box */}
            <div className="p-4 rounded-2xl bg-surface-container-low border border-secondary/20 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-secondary uppercase tracking-wider flex items-center gap-1">
                  <span className="material-symbols-outlined text-sm">bedtime</span>
                  Night Regimen
                </span>
                <span className="text-[0.65rem] text-on-surface-variant font-medium">Biphasic / Basal</span>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Insulin Brand / Type</label>
                <input
                  type="text"
                  value={settings.night_insulin_brand || '30/70 Biphasic Mix'}
                  onChange={(e) => handleChange('night_insulin_brand', e.target.value)}
                  placeholder="e.g. 30/70 Biphasic, Lantus, Tresiba, Mixtard"
                  className="w-full px-3 py-2 rounded-xl bg-surface-container border border-white/10 text-on-surface text-xs font-semibold focus:outline-none focus:ring-1 focus:ring-secondary"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Target Time</label>
                  <input
                    type="time"
                    value={settings.night_target_time || '20:30'}
                    onChange={(e) => handleChange('night_target_time', e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-secondary font-bold text-xs"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Default Units (U)</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={settings.night_30_70_units}
                    onChange={(e) => handleChange('night_30_70_units', Number(e.target.value))}
                    className="w-full px-2.5 py-1.5 rounded-xl bg-surface-container border border-white/10 text-secondary font-bold text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] text-on-surface-variant font-semibold block mb-1">Meal / Context Note</label>
                <input
                  type="text"
                  value={settings.night_meal_note || 'Before PG dinner (Chapati / Rice)'}
                  onChange={(e) => handleChange('night_meal_note', e.target.value)}
                  className="w-full px-3 py-1.5 rounded-xl bg-surface-container border border-white/10 text-on-surface-variant text-[11px]"
                />
              </div>
            </div>
          </div>
        </div>

        {/* SECTION 2: PERSONAL IDENTITY & PHYSICAL METRICS */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
            <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-4 border-b border-surface-container-high/40 mb-4">
              <span className="material-symbols-outlined text-secondary">person</span>
              <span>Personal Profile</span>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">Display Name</label>
                <input
                  type="text"
                  value={settings.display_name}
                  onChange={(e) => handleChange('display_name', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">Email Address (Profile / Reports)</label>
                <input
                  type="email"
                  value={settings.email || ''}
                  onChange={(e) => handleChange('email', e.target.value)}
                  placeholder="e.g. yourname@gmail.com"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-on-surface-variant/40"
                />
                <p className="text-[10px] text-on-surface-variant mt-1">
                  Used on doctor export reports and profile identification. Sign in with Google on the Account page to link cloud sync.
                </p>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Age</label>
                  <input
                    type="number"
                    value={settings.age ?? 20}
                    onChange={(e) => handleChange('age', Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Gender</label>
                  <input
                    type="text"
                    value={settings.gender || 'Male'}
                    onChange={(e) => handleChange('gender', e.target.value)}
                    placeholder="Male / Female / Other"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Height (cm)</label>
                  <input
                    type="number"
                    value={settings.height_cm}
                    onChange={(e) => handleChange('height_cm', Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Weight (kg)</label>
                  <input
                    type="number"
                    value={settings.weight_kg}
                    onChange={(e) => handleChange('weight_kg', Number(e.target.value))}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Location & Lifestyle Context */}
          <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
            <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-4 border-b border-surface-container-high/40 mb-4">
              <span className="material-symbols-outlined text-tertiary">location_on</span>
              <span>Location &amp; Lifestyle Context</span>
            </div>

            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Current City</label>
                  <input
                    type="text"
                    value={settings.city || 'Bangalore'}
                    onChange={(e) => handleChange('city', e.target.value)}
                    placeholder="e.g. Bangalore, Mumbai"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-on-surface-variant block mb-1 font-semibold">Living Area / PG</label>
                  <input
                    type="text"
                    value={settings.residence_area ?? ''}
                    onChange={(e) => handleChange('residence_area', e.target.value)}
                    placeholder="e.g. Koramangala PG"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
              </div>

              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">Native Place / State</label>
                <input
                  type="text"
                  value={settings.native_location ?? ''}
                  onChange={(e) => handleChange('native_location', e.target.value)}
                  placeholder="e.g. Karnataka, India"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">Lifestyle / Routine Summary</label>
                <input
                  type="text"
                  value={settings.lifestyle_note ?? ''}
                  onChange={(e) => handleChange('lifestyle_note', e.target.value)}
                  placeholder="e.g. Studying at university, daily workout routine"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>

              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">Timezone</label>
                <select
                  value={settings.timezone || 'Asia/Kolkata'}
                  onChange={(e) => handleChange('timezone', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer"
                >
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz.value} value={tz.value} className="bg-surface-container text-on-surface">
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>

        {/* SECTION 3: CLINICAL & EMERGENCY CONTACTS */}
        <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
          <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-4 border-b border-surface-container-high/40 mb-4">
            <span className="material-symbols-outlined text-primary">medical_services</span>
            <span>Physician &amp; Emergency Contacts (For Doctor Consultation Reports)</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Doctor / Endocrinologist</label>
              <input
                type="text"
                value={settings.doctor_name || ''}
                onChange={(e) => handleChange('doctor_name', e.target.value)}
                placeholder="e.g. Dr. S. Ramanathan, MD"
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Clinic / Hospital</label>
              <input
                type="text"
                value={settings.clinic_name || ''}
                onChange={(e) => handleChange('clinic_name', e.target.value)}
                placeholder="e.g. Manipal BLR / Clinic"
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Doctor Phone</label>
              <input
                type="tel"
                value={settings.doctor_phone || ''}
                onChange={(e) => handleChange('doctor_phone', e.target.value)}
                placeholder="+91 98420 12345"
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Emergency Contact Phone</label>
              <input
                type="tel"
                value={settings.emergency_contact_phone || ''}
                onChange={(e) => handleChange('emergency_contact_phone', e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          </div>
        </div>

        {/* SECTION: DAILY NUTRITION & MACRO TARGETS */}
        <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
          <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-4 border-b border-surface-container-high/40 mb-4">
            <span className="material-symbols-outlined text-tertiary">monitor_weight</span>
            <span>Daily Nutrition &amp; Fitness Targets</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Daily Carbs Target (g)</label>
              <input
                type="number"
                min="0"
                value={settings.daily_target_carbs_g ?? 180}
                onChange={(e) => handleChange('daily_target_carbs_g', Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-primary"
              />
              <span className="text-[10px] text-outline mt-1 block">For insulin bolus matching</span>
            </div>

            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Daily Protein Target (g)</label>
              <input
                type="number"
                min="0"
                value={settings.daily_target_protein_g ?? 75}
                onChange={(e) => handleChange('daily_target_protein_g', Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-secondary"
              />
              <span className="text-[10px] text-outline mt-1 block">Muscle recovery &amp; workout</span>
            </div>

            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Daily Fiber Target (g)</label>
              <input
                type="number"
                min="0"
                value={settings.daily_target_fiber_g ?? 30}
                onChange={(e) => handleChange('daily_target_fiber_g', Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-tertiary"
              />
              <span className="text-[10px] text-outline mt-1 block">Slows carb digestion</span>
            </div>

            <div>
              <label className="text-on-surface-variant block mb-1 font-semibold">Daily Max Sugar (g)</label>
              <input
                type="number"
                min="0"
                step="1"
                value={settings.daily_max_sugar_g ?? 25}
                onChange={(e) => handleChange('daily_max_sugar_g', Number(e.target.value))}
                className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-sm focus:outline-none focus:ring-1 focus:ring-pink-400"
              />
              <span className="text-[10px] text-outline mt-1 block">WHO / ADA guideline for spike control</span>
            </div>
          </div>

          {/* AI Vision Plate Scanner Config */}
          <div className="mt-5 pt-4 border-t border-surface-container-high/40">
            <div className="flex items-center justify-between mb-2">
              <label className="text-on-surface-variant font-semibold flex items-center gap-1.5 text-xs">
                <span className="material-symbols-outlined text-tertiary text-sm">auto_awesome</span>
                <span>AI Photo Plate Scanner Key (OpenAI, Groq, or Gemini)</span>
              </label>
              <div className="flex items-center gap-2">
                <a
                  href="https://console.groq.com/keys"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-tertiary hover:underline font-semibold flex items-center gap-0.5"
                >
                  <span>Groq</span>
                  <span className="material-symbols-outlined text-xs">open_in_new</span>
                </a>
                <span className="text-outline text-xs">|</span>
                <a
                  href="https://platform.openai.com/api-keys"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-tertiary hover:underline font-semibold flex items-center gap-0.5"
                >
                  <span>OpenAI</span>
                  <span className="material-symbols-outlined text-xs">open_in_new</span>
                </a>
                <span className="text-outline text-xs">|</span>
                <a
                  href="https://aistudio.google.com/app/apikey"
                  target="_blank"
                  rel="noreferrer"
                  className="text-[11px] text-tertiary hover:underline font-semibold flex items-center gap-0.5"
                >
                  <span>Gemini</span>
                  <span className="material-symbols-outlined text-xs">open_in_new</span>
                </a>
              </div>
            </div>
            <input
              type="password"
              value={settings.groq_api_key || settings.openai_api_key || settings.gemini_api_key || ''}
              onChange={(e) => {
                const val = e.target.value.trim();
                if (val.startsWith('gsk_')) {
                  handleChange('groq_api_key', val);
                  handleChange('openai_api_key', '');
                  handleChange('gemini_api_key', '');
                } else if (val.startsWith('sk-')) {
                  handleChange('openai_api_key', val);
                  handleChange('groq_api_key', '');
                  handleChange('gemini_api_key', '');
                } else {
                  handleChange('gemini_api_key', val);
                  handleChange('groq_api_key', '');
                  handleChange('openai_api_key', '');
                }
              }}
              placeholder="sk-... (OpenAI), gsk_... (Groq), or AIzaSy... (Gemini)"
              className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-tertiary"
            />
            <p className="text-[10px] text-outline mt-1.5">
              Supports OpenAI (<code>sk-...</code>), Groq (<code>gsk_...</code>), and Google Gemini (<code>AIza...</code>) keys for meal photo scanning.
            </p>
          </div>
        </div>

        {/* SECTION: QUICK FOOD CHIPS */}
        <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
          <div className="flex items-center justify-between pb-4 border-b border-surface-container-high/40 mb-4">
            <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold">
              <span className="material-symbols-outlined text-tertiary">restaurant</span>
              <span>Quick Food Chips &amp; Portions</span>
            </div>
            <button
              type="button"
              onClick={handleResetFoodChips}
              className="text-xs text-on-surface-variant hover:text-tertiary flex items-center gap-1 font-semibold transition-colors cursor-pointer"
            >
              <span className="material-symbols-outlined text-xs">restart_alt</span>
              <span>Reset to default</span>
            </button>
          </div>

          <p className="text-xs text-on-surface-variant mb-3">
            One-tap chips that appear in the Food Log sheet. Tap a chip while logging to choose exact weights (e.g. 100g Rice) or quantities (e.g. 3 Egg).
          </p>

          <div className="flex flex-wrap gap-2 mb-4">
            {(Array.isArray(settings.food_chips) && settings.food_chips.length > 0
              ? settings.food_chips
              : COMMON_FOOD_CHIPS
            ).map((chip) => (
              <span
                key={chip}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-tertiary-container/20 border border-tertiary/30 text-on-surface rounded-full shadow-sm"
              >
                + {chip}
                <button
                  type="button"
                  onClick={() => handleRemoveFoodChip(chip)}
                  className="hover:text-red-400 text-on-surface-variant p-0.5 rounded-full transition-colors cursor-pointer"
                  title={`Remove ${chip}`}
                >
                  ✕
                </button>
              </span>
            ))}
          </div>

          <div className="flex gap-2 max-w-md">
            <input
              type="text"
              value={newFoodChipText}
              onChange={(e) => setNewFoodChipText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleAddFoodChip();
                }
              }}
              placeholder='Add item (e.g. "oats", "chicken", "paneer")...'
              className="flex-1 px-3.5 py-2 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-tertiary"
            />
            <button
              type="button"
              onClick={handleAddFoodChip}
              className="px-4 py-2 rounded-xl bg-tertiary-container text-on-tertiary-container hover:bg-tertiary hover:text-on-tertiary font-bold text-xs transition-all active:scale-95 cursor-pointer"
            >
              Add Chip
            </button>
          </div>
        </div>

        {/* SECTION: AI FOOD & NUTRITION INTELLIGENCE */}
        <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-surface-container-high/40">
            <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold">
              <span className="material-symbols-outlined text-teal-400">auto_awesome</span>
              <span>AI Food &amp; Fitness Macro Intelligence</span>
            </div>
            <span
              className={`text-[11px] px-3 py-1 rounded-full font-bold border self-start sm:self-auto ${
                Boolean(
                  settings.groq_api_key ||
                    settings.gemini_api_key ||
                    settings.openai_api_key ||
                    settings.anthropic_api_key ||
                    settings.openrouter_api_key ||
                    settings.custom_ai_api_key
                )
                  ? 'bg-teal-500/20 text-teal-300 border-teal-500/30'
                  : 'bg-surface-container-high text-on-surface-variant border-white/10'
              }`}
            >
              {settings.groq_api_key
                ? 'Groq AI Active'
                : settings.gemini_api_key
                ? 'Gemini AI Active'
                : settings.openai_api_key
                ? 'OpenAI Active'
                : settings.anthropic_api_key
                ? 'Claude Active'
                : settings.openrouter_api_key
                ? 'OpenRouter Active'
                : settings.custom_ai_api_key
                ? 'Custom AI Active'
                : 'No API Key Configured'}
            </span>
          </div>

          <p className="text-xs text-on-surface-variant leading-relaxed">
            Configure your AI key to automatically read what food you enter with quantities (e.g. &ldquo;6 Chapathi, 200g semiya / upma&rdquo;) and calculate precision carbs, protein, fiber, sugar &amp; energy for the <strong>Fitness Macros &amp; Nutrients</strong> tracker.
          </p>

          <div className="space-y-4 text-xs">
            {/* Preferred AI Provider */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">
                  Preferred AI Provider
                </label>
                <select
                  value={settings.ai_provider || 'auto'}
                  onChange={(e) => handleChange('ai_provider', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-teal-400 cursor-pointer"
                >
                  <option value="auto">Auto-Detect from API Key (Recommended)</option>
                  <option value="groq">Groq (Ultra-Fast, Free tier available)</option>
                  <option value="gemini">Google Gemini (Gemini 2.5/1.5 Flash)</option>
                  <option value="openai">OpenAI (GPT-4o-mini / GPT-4o)</option>
                  <option value="anthropic">Anthropic Claude (Claude 3.5 Haiku/Sonnet)</option>
                  <option value="openrouter">OpenRouter (Multi-model hub)</option>
                  <option value="custom">Custom OpenAI-Compatible Endpoint</option>
                </select>
              </div>

              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">
                  Model Override (Optional)
                </label>
                <input
                  type="text"
                  value={settings.ai_model || ''}
                  onChange={(e) => handleChange('ai_model', e.target.value)}
                  placeholder="e.g. llama-3.3-70b-versatile, gemini-2.5-flash, gpt-4o-mini"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-teal-400"
                />
              </div>
            </div>

            {/* Custom Base URL if custom is selected */}
            {(settings.ai_provider === 'custom' || settings.ai_custom_base_url) && (
              <div>
                <label className="text-on-surface-variant block mb-1 font-semibold">
                  Custom OpenAI-Compatible Base URL
                </label>
                <input
                  type="text"
                  value={settings.ai_custom_base_url || ''}
                  onChange={(e) => handleChange('ai_custom_base_url', e.target.value)}
                  placeholder="e.g. https://api.deepseek.com/v1 or http://localhost:11434/v1"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none focus:ring-1 focus:ring-teal-400"
                />
              </div>
            )}

            {/* API Keys Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              {/* Groq Key */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-on-surface-variant font-semibold">Groq API Key (Free &amp; Ultra-Fast)</label>
                  <a
                    href="https://console.groq.com/keys"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-teal-400 hover:underline"
                  >
                    Get Free Key ↗
                  </a>
                </div>
                <div className="relative">
                  <input
                    type={showAiKey ? 'text' : 'password'}
                    value={settings.groq_api_key || ''}
                    onChange={(e) => handleChange('groq_api_key', e.target.value.trim())}
                    placeholder="gsk_..."
                    className="w-full px-3.5 py-2.5 pr-10 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-teal-400"
                  />
                  <button
                    type="button"
                    onClick={() => setShowAiKey(!showAiKey)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface"
                    title={showAiKey ? 'Hide key' : 'Show key'}
                  >
                    <span className="material-symbols-outlined text-base">
                      {showAiKey ? 'visibility_off' : 'visibility'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Google Gemini Key */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-on-surface-variant font-semibold">Google Gemini API Key</label>
                  <a
                    href="https://aistudio.google.com/app/apikey"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-teal-400 hover:underline"
                  >
                    Get Free Key ↗
                  </a>
                </div>
                <input
                  type={showAiKey ? 'text' : 'password'}
                  value={settings.gemini_api_key || ''}
                  onChange={(e) => handleChange('gemini_api_key', e.target.value.trim())}
                  placeholder="AIzaSy..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-teal-400"
                />
              </div>

              {/* OpenAI Key */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-on-surface-variant font-semibold">OpenAI API Key</label>
                  <a
                    href="https://platform.openai.com/api-keys"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-teal-400 hover:underline"
                  >
                    Get Key ↗
                  </a>
                </div>
                <input
                  type={showAiKey ? 'text' : 'password'}
                  value={settings.openai_api_key || ''}
                  onChange={(e) => handleChange('openai_api_key', e.target.value.trim())}
                  placeholder="sk-..."
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-teal-400"
                />
              </div>

              {/* Anthropic / OpenRouter / Custom Key */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-on-surface-variant font-semibold">Anthropic Claude / Other AI Key</label>
                  <a
                    href="https://console.anthropic.com/"
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] text-teal-400 hover:underline"
                  >
                    Claude ↗
                  </a>
                </div>
                <input
                  type={showAiKey ? 'text' : 'password'}
                  value={
                    settings.anthropic_api_key ||
                    settings.openrouter_api_key ||
                    settings.custom_ai_api_key ||
                    ''
                  }
                  onChange={(e) => {
                    const val = e.target.value.trim();
                    if (val.startsWith('sk-ant-')) {
                      handleChange('anthropic_api_key', val);
                    } else if (val.startsWith('sk-or-')) {
                      handleChange('openrouter_api_key', val);
                    } else {
                      handleChange('custom_ai_api_key', val);
                    }
                  }}
                  placeholder="sk-ant-... or sk-or-... or custom key"
                  className="w-full px-3.5 py-2.5 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs font-mono focus:outline-none focus:ring-1 focus:ring-teal-400"
                />
              </div>
            </div>

            {/* Test Connection Button & Status */}
            <div className="pt-2 border-t border-surface-container-high/40 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
              <span className="text-[11px] text-on-surface-variant">
                Tests AI by parsing: <em>&ldquo;6 Chapathi, 200g semiya / upma&rdquo;</em>
              </span>
              <button
                type="button"
                onClick={handleTestAi}
                disabled={testAiStatus === 'testing'}
                className="px-4 py-2 rounded-xl bg-teal-500/20 hover:bg-teal-500/30 text-teal-300 border border-teal-500/40 text-xs font-bold transition-all active:scale-95 disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
              >
                <span className={`material-symbols-outlined text-sm ${testAiStatus === 'testing' ? 'animate-spin' : ''}`}>
                  {testAiStatus === 'testing' ? 'progress_activity' : 'network_check'}
                </span>
                <span>{testAiStatus === 'testing' ? 'Testing AI Connection...' : 'Test AI Food Estimation'}</span>
              </button>
            </div>

            {testAiMessage && (
              <div
                className={`p-3.5 rounded-2xl text-xs space-y-2 border ${
                  testAiStatus === 'success'
                    ? 'bg-teal-500/10 border-teal-500/30 text-teal-300'
                    : testAiMessage.toLowerCase().includes('credit') ||
                      testAiMessage.toLowerCase().includes('quota') ||
                      testAiMessage.toLowerCase().includes('billing')
                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-200'
                    : 'bg-error-container/20 border-error/30 text-error'
                }`}
              >
                <div className="flex items-start gap-2">
                  <span className="material-symbols-outlined text-base shrink-0 mt-0.5">
                    {testAiStatus === 'success'
                      ? 'check_circle'
                      : testAiMessage.toLowerCase().includes('credit') ||
                        testAiMessage.toLowerCase().includes('quota')
                      ? 'account_balance_wallet'
                      : 'error'}
                  </span>
                  <span className="leading-relaxed">{testAiMessage}</span>
                </div>

                {(testAiMessage.toLowerCase().includes('credit') ||
                  testAiMessage.toLowerCase().includes('quota') ||
                  testAiMessage.toLowerCase().includes('billing')) && (
                  <div className="p-3 rounded-xl bg-teal-500/15 border border-teal-500/30 text-teal-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mt-2">
                    <div className="space-y-0.5">
                      <span className="font-bold text-teal-100 flex items-center gap-1">
                        <span className="material-symbols-outlined text-sm text-teal-300">lightbulb</span>
                        <span>Use 100% Free AI (No Credits or Card Needed)</span>
                      </span>
                      <p className="text-[11px] text-teal-200/90 leading-tight">
                        Switch Preferred AI Provider to <strong>Google Gemini</strong> or <strong>Groq</strong> to avoid OpenAI prepaid billing.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        handleChange('ai_provider', 'gemini');
                        const updated = saveSettings({ ...settings, ai_provider: 'gemini' });
                        syncSettingsToSupabase(updated);
                        setTestAiMessage('Switched preferred provider to Google Gemini! Click "Test AI Food Estimation" to verify.');
                        setTestAiStatus('idle');
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-teal-400 text-black font-bold text-xs shrink-0 cursor-pointer hover:bg-teal-300 transition-all shadow-sm"
                    >
                      Switch to Gemini (Free)
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Save Bar */}
        <div className="flex items-center justify-between gap-4 p-4 rounded-3xl bg-surface-container-lowest/80 border border-white/5 backdrop-blur-md">
          <span className="text-xs text-on-surface-variant">
            Changes update your dashboard, timeline, and export reports in real-time.
          </span>
          <button
            type="submit"
            disabled={isSavingSettings}
            className="px-6 py-3 rounded-full bg-primary-container text-on-primary font-bold text-xs hover:bg-primary transition-all active:scale-95 shadow-lg shadow-primary/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {isSavingSettings && <span className="material-symbols-outlined text-sm animate-spin">progress_activity</span>}
            <span>{isSavingSettings ? 'Saving to Database...' : 'Save All Preferences'}</span>
          </button>
        </div>
      </form>

      {/* SECTION 4: DATA & PRIVACY MANAGEMENT */}
      <div className="rounded-3xl bg-surface-container/70 border border-white/5 backdrop-blur-xl p-6 shadow-xl">
        <div className="flex items-center gap-2 font-headline-sm text-sm text-on-surface font-bold pb-3 border-b border-surface-container-high/40 mb-4">
          <span className="material-symbols-outlined text-secondary">database</span>
          <span>Data Storage &amp; Demo Rhythms</span>
        </div>

        <div className="mb-4 flex flex-col gap-3 rounded-2xl bg-secondary-container/15 border border-secondary/20 p-4">
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="font-headline-sm text-xs text-on-surface font-bold">Cloud Sync &amp; Multi-Device Consistency</span>
                {pendingQueueCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-secondary/20 text-secondary border border-secondary/30">
                    {pendingQueueCount} pending
                  </span>
                )}
              </div>
              <p className="font-body-md text-[11px] text-on-surface-variant max-w-lg">
                {pendingQueueCount > 0
                  ? `${pendingQueueCount} local update${pendingQueueCount > 1 ? 's' : ''} waiting to sync to the cloud database.`
                  : 'All local records match your cloud database connection.'}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {pendingQueueCount > 0 && (
                <button
                  onClick={handleClearPendingQueue}
                  type="button"
                  className="px-3 py-2 rounded-full bg-surface-container-high hover:bg-surface-bright text-on-surface-variant hover:text-on-surface font-label-md text-xs font-semibold transition-all whitespace-nowrap border border-white/10"
                  title="Keep logs stored locally on this device and clear the pending sync queue"
                >
                  Clear Queue ({pendingQueueCount})
                </button>
              )}
              <button
                onClick={handleManualSync}
                type="button"
                disabled={isSyncingServer}
                className="px-4 py-2 rounded-full bg-secondary-container hover:bg-secondary text-on-secondary-container font-label-md text-xs font-bold transition-all whitespace-nowrap disabled:opacity-60 flex items-center gap-1.5"
              >
                <span className={`material-symbols-outlined text-sm ${isSyncingServer ? 'animate-spin' : ''}`}>sync</span>
                <span>{isSyncingServer ? 'Syncing...' : 'Sync Now'}</span>
              </button>
            </div>
          </div>

          <div className="pt-3 border-t border-secondary/15 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
            <div className="text-[11px] text-on-surface-variant">
              <span className="font-semibold text-on-surface">Device Sync Actions:</span> Push all logs on this phone to the cloud, or pull fresh from the cloud to overwrite local demo entries.
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                onClick={handleForcePushToCloud}
                type="button"
                disabled={isSyncingServer}
                title="Upload all entries on this device to your cloud account so laptop reflects them"
                className="px-3 py-1.5 rounded-full bg-surface-container-high hover:bg-surface-bright text-primary border border-primary/25 font-label-md text-xs font-bold transition-all whitespace-nowrap disabled:opacity-60 flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">cloud_upload</span>
                <span>Push Device to Cloud</span>
              </button>
              <button
                onClick={handleRestoreFromCloud}
                type="button"
                disabled={isSyncingServer}
                title="Wipe local demo cache and download the clean records from the cloud database"
                className="px-3 py-1.5 rounded-full bg-surface-container-high hover:bg-surface-bright text-secondary border border-secondary/25 font-label-md text-xs font-bold transition-all whitespace-nowrap disabled:opacity-60 flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-sm">cloud_download</span>
                <span>Restore from Cloud</span>
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="font-headline-sm text-xs text-on-surface font-bold">14-Day Realistic Bangalore PG Sample</div>
            <p className="font-body-md text-[11px] text-on-surface-variant max-w-lg">
              Seed realistic rice-spike patterns, morning runs, and meal telemetry to explore the charts and insights.
            </p>
          </div>
          <button
            onClick={handleSeedDemoData}
            type="button"
            className="px-4 py-2 rounded-full bg-surface-container-high hover:bg-surface-bright text-primary border border-primary/20 font-label-md text-xs font-bold transition-all whitespace-nowrap"
          >
            Load 14-Day Sample Data
          </button>
        </div>

        <div className="mt-4 pt-4 border-t border-surface-container-high/30 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="font-headline-sm text-xs text-on-surface font-bold">Deduplicate Log Entries</div>
            <p className="font-body-md text-[11px] text-on-surface-variant max-w-lg">
              Safely clean up duplicate dinner or meal entries across your local cache and Supabase cloud database.
            </p>
          </div>
          <button
            onClick={handleDeduplicate}
            type="button"
            className="px-4 py-2 rounded-full bg-surface-container-high hover:bg-surface-bright text-secondary border border-secondary/20 font-label-md text-xs font-bold transition-all whitespace-nowrap flex items-center justify-center gap-1.5"
          >
            <span className="material-symbols-outlined text-sm">auto_fix_high</span>
            <span>Clean Duplicates</span>
          </button>
        </div>

        <div className="mt-4 pt-4 border-t border-surface-container-high/30 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="font-headline-sm text-xs text-error font-bold">Reset Local Log Storage</div>
            <p className="font-body-md text-[11px] text-on-surface-variant">
              Permanently clear all logs, meals, and meter values from this device.
            </p>
          </div>
          <button
            onClick={handleResetData}
            type="button"
            className="px-4 py-2 rounded-full bg-error-container/20 hover:bg-error-container/30 text-error border border-error/20 font-label-md text-xs font-bold transition-all whitespace-nowrap"
          >
            Clear All Data
          </button>
        </div>
      </div>

      {/* SECTION 5: ADVANCED DEVELOPER SETTINGS (COLLAPSED) */}
      <div className="rounded-3xl bg-surface-container-lowest/50 border border-white/5 p-4 text-xs">
        <button
          type="button"
          onClick={() => setShowDevVault(!showDevVault)}
          className="w-full flex items-center justify-between text-on-surface-variant hover:text-on-surface font-semibold text-xs transition-colors"
        >
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-base">terminal</span>
            <span>Advanced Developer Cloud Credentials (Self-Hosted Supabase)</span>
          </div>
          <span className="material-symbols-outlined text-base">
            {showDevVault ? 'expand_less' : 'expand_more'}
          </span>
        </button>

        {showDevVault && (
          <form onSubmit={handleSaveSupabase} className="mt-4 pt-3 border-t border-white/5 space-y-3">
            <p className="text-[11px] text-on-surface-variant">
              Optional: For self-hosting engineers who want to point Feelog to their private Supabase Postgres cluster.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] uppercase font-bold text-on-surface-variant block mb-1">Supabase URL</label>
                <input
                  type="text"
                  value={supabaseUrl}
                  onChange={(e) => setSupabaseUrl(e.target.value)}
                  placeholder="https://xyzcompany.supabase.co"
                  className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none"
                />
              </div>
              <div>
                <label className="text-[10px] uppercase font-bold text-on-surface-variant block mb-1">Anon Public Key</label>
                <input
                  type="password"
                  value={supabaseKey}
                  onChange={(e) => setSupabaseKey(e.target.value)}
                  placeholder="eyJhbGciOi..."
                  className="w-full px-3 py-2 rounded-xl bg-surface-container-low border border-white/10 text-on-surface text-xs focus:outline-none"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingSupabase}
              className="py-2 px-4 rounded-full bg-secondary-container text-on-secondary font-bold text-xs"
            >
              {savingSupabase ? 'Saving...' : 'Save Developer Keys'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
