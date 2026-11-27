/* eslint-disable @next/next/no-img-element */
'use client';

import React, { useRef, useState, useEffect } from 'react';
import {
  MealType,
  CarbSize,
  FoodLog,
  COMMON_FOOD_CHIPS,
  FOOD_PORTIONS_MAP,
  FoodTextEstimateItemBreakdown,
  UserSettings,
} from '@/types';
import { getCurrentTimeIST, getDefaultMealTypeByHour, getCurrentHourIST } from '@/lib/date-utils';
import { saveFoodLog, getActiveUserId, getSettings, saveSettings } from '@/lib/sync-storage';
import { estimateNutrientsFromItems, parseFoodItemsWithDetails } from '@/lib/macro-calculator';

interface FoodSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
  dateStr: string;
  initialData?: FoodLog | null;
}

export default function FoodSheet({
  isOpen,
  onClose,
  onSaved,
  dateStr,
  initialData,
}: FoodSheetProps) {
  const [meal, setMeal] = useState<MealType>('lunch');
  const [logTime, setLogTime] = useState<string>(getCurrentTimeIST());
  const [items, setItems] = useState<string>('');
  const [carbSize, setCarbSize] = useState<CarbSize>('medium');
  const [note, setNote] = useState<string>('');
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);

  // Macro fields
  const [carbsG, setCarbsG] = useState<number | ''>('');
  const [proteinG, setProteinG] = useState<number | ''>('');
  const [fiberG, setFiberG] = useState<number | ''>('');
  const [sugarG, setSugarG] = useState<number | ''>('');
  const [calories, setCalories] = useState<number | ''>('');
  const [isMacrosManuallyEdited, setIsMacrosManuallyEdited] = useState<boolean>(false);

  // AI Scanner & Text Macro Estimator state
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [isEstimatingAi, setIsEstimatingAi] = useState<boolean>(false);
  const [scanMessage, setScanMessage] = useState<{ text: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [showKeyPrompt, setShowKeyPrompt] = useState<boolean>(false);
  const [keyPromptTarget, setKeyPromptTarget] = useState<'text' | 'plate'>('text');
  const [tempApiKey, setTempApiKey] = useState<string>('');
  const [tempProvider, setTempProvider] = useState<'auto' | 'groq' | 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'custom'>('auto');
  const [tempCustomModel, setTempCustomModel] = useState<string>('');
  const [tempCustomBaseUrl, setTempCustomBaseUrl] = useState<string>('');
  const [aiParsedBreakdown, setAiParsedBreakdown] = useState<FoodTextEstimateItemBreakdown[] | null>(null);
  const [aiExplanation, setAiExplanation] = useState<string | null>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const cameraVideoRef = useRef<HTMLVideoElement>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);

  // Quick Food Chips customization state
  const [foodChips, setFoodChips] = useState<string[]>(COMMON_FOOD_CHIPS);
  const [isEditingChips, setIsEditingChips] = useState<boolean>(false);
  const [newChipInput, setNewChipInput] = useState<string>('');

  // Interactive Weight / Quantity portion selection state
  const [selectedChipForPortion, setSelectedChipForPortion] = useState<string | null>(null);
  const [customPortionInput, setCustomPortionInput] = useState<string>('');

  // Live parsed details for recognized food items and their nutrient breakdown
  const parsedItemDetails = React.useMemo(() => parseFoodItemsWithDetails(items), [items]);

  useEffect(() => {
    if (isOpen) {
      setScanMessage(null);
      setShowKeyPrompt(false);
      setAiParsedBreakdown(null);
      setAiExplanation(null);
      setSelectedChipForPortion(null);
      setCustomPortionInput('');

      const currentSettings = getSettings();
      if (Array.isArray(currentSettings.food_chips) && currentSettings.food_chips.length > 0) {
        setFoodChips(currentSettings.food_chips);
      } else {
        setFoodChips(COMMON_FOOD_CHIPS);
      }
      setIsEditingChips(false);
      setNewChipInput('');

      if (initialData) {
        setMeal(initialData.meal);
        setLogTime(initialData.log_time);
        setItems(initialData.items);
        setCarbSize(initialData.carb_size || 'medium');
        setNote(initialData.note || '');
        setPhotoPreview(initialData.photo_url || null);

        if (
          initialData.carbs_g != null ||
          initialData.protein_g != null ||
          initialData.fiber_g != null ||
          initialData.sugar_g != null
        ) {
          setCarbsG(initialData.carbs_g ?? '');
          setProteinG(initialData.protein_g ?? '');
          setFiberG(initialData.fiber_g ?? '');
          setSugarG(initialData.sugar_g ?? '');
          setCalories(initialData.calories ?? '');
          setIsMacrosManuallyEdited(true);
        } else {
          // Estimate for legacy logs
          const est = estimateNutrientsFromItems(initialData.items, initialData.carb_size || 'medium');
          setCarbsG(est.carbs_g);
          setProteinG(est.protein_g);
          setFiberG(est.fiber_g);
          setSugarG(est.sugar_g);
          setCalories(est.calories);
          setIsMacrosManuallyEdited(false);
        }
      } else {
        const defaultMeal = getDefaultMealTypeByHour(getCurrentHourIST());
        setMeal(defaultMeal);
        setLogTime(getCurrentTimeIST());
        setItems('');
        setCarbSize('medium');
        setNote('');
        setPhotoPreview(null);

        const est = estimateNutrientsFromItems('', 'medium');
        setCarbsG(est.carbs_g);
        setProteinG(est.protein_g);
        setFiberG(est.fiber_g);
        setSugarG(est.sugar_g);
        setCalories(est.calories);
        setIsMacrosManuallyEdited(false);
      }
    }
  }, [isOpen, initialData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    return () => {
      cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  useEffect(() => {
    if (!isOpen && cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((track) => track.stop());
      cameraStreamRef.current = null;
      setIsCameraOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    const video = cameraVideoRef.current;
    const stream = cameraStreamRef.current;
    if (!isCameraOpen || !video || !stream) return;

    video.srcObject = stream;
    return () => {
      video.srcObject = null;
    };
  }, [isCameraOpen]);

  if (!isOpen) return null;

  // Auto-update nutrients if user hasn't explicitly customized them
  const updateNutrientEstimates = (newItems: string, newCarbSize: CarbSize) => {
    if (!isMacrosManuallyEdited) {
      const est = estimateNutrientsFromItems(newItems, newCarbSize);
      setCarbsG(est.carbs_g);
      setProteinG(est.protein_g);
      setFiberG(est.fiber_g);
      setSugarG(est.sugar_g);
      setCalories(est.calories);
    }
  };

  const handleChipClick = (chip: string) => {
    // If clicking the same chip that has portion selector open, toggle it off
    if (selectedChipForPortion === chip) {
      setSelectedChipForPortion(null);
      setCustomPortionInput('');
      return;
    }

    // Check if food has defined quick portions (like Rice with 100g/150g or Egg with 1/2/3)
    const normalizedKey = chip.toLowerCase().trim();
    const portionInfo = FOOD_PORTIONS_MAP[normalizedKey];

    if (portionInfo && portionInfo.quickPortions.length > 0) {
      setSelectedChipForPortion(chip);
      setCustomPortionInput('');
    } else {
      // Direct append if no specific portion map
      handleAppendPortion(chip);
    }
  };

  const handleAppendPortion = (portionValue: string) => {
    setItems((prev) => {
      const trimmed = prev.trim();
      let nextItems = '';
      if (!trimmed) {
        nextItems = portionValue;
      } else {
        nextItems = `${trimmed}, ${portionValue}`;
      }
      setAiParsedBreakdown(null);
      setAiExplanation(null);
      updateNutrientEstimates(nextItems, carbSize);
      return nextItems;
    });
    setSelectedChipForPortion(null);
    setCustomPortionInput('');
  };

  const handleRemoveItemSegment = (segmentRaw: string) => {
    setItems((prev) => {
      const parts = prev
        .split(/[,+\n]+/)
        .map((s) => s.trim())
        .filter((s) => s.toLowerCase() !== segmentRaw.toLowerCase() && s.length > 0);
      const nextItems = parts.join(', ');
      setAiParsedBreakdown(null);
      setAiExplanation(null);
      updateNutrientEstimates(nextItems, carbSize);
      return nextItems;
    });
  };

  const handleAddChip = () => {
    const trimmed = newChipInput.trim().toLowerCase();
    if (!trimmed) return;
    if (foodChips.some((c) => c.toLowerCase() === trimmed)) {
      setNewChipInput('');
      return;
    }
    const updated = [...foodChips, trimmed];
    setFoodChips(updated);
    setNewChipInput('');
    const curSettings = getSettings();
    saveSettings({ ...curSettings, food_chips: updated });
  };

  const handleRemoveChip = (chipToRemove: string) => {
    const updated = foodChips.filter((c) => c !== chipToRemove);
    setFoodChips(updated);
    const curSettings = getSettings();
    saveSettings({ ...curSettings, food_chips: updated });
  };

  const handleResetChips = () => {
    setFoodChips(COMMON_FOOD_CHIPS);
    const curSettings = getSettings();
    saveSettings({ ...curSettings, food_chips: COMMON_FOOD_CHIPS });
  };

  const handleItemsChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextVal = e.target.value;
    setItems(nextVal);
    setAiParsedBreakdown(null);
    setAiExplanation(null);
    updateNutrientEstimates(nextVal, carbSize);
  };

  const handleCarbSizeChange = (newSize: CarbSize) => {
    setCarbSize(newSize);
    updateNutrientEstimates(items, newSize);
  };

  const handleForceRecalculate = () => {
    const est = estimateNutrientsFromItems(items, carbSize);
    setCarbsG(est.carbs_g);
    setProteinG(est.protein_g);
    setFiberG(est.fiber_g);
    setSugarG(est.sugar_g);
    setCalories(est.calories);
    setAiParsedBreakdown(null);
    setAiExplanation(null);
    setIsMacrosManuallyEdited(false);
  };

  // Client-side image compression to prevent exceeding localStorage quota (~5MB) or Supabase payload limit
  const compressImage = (file: File, maxDim = 800, quality = 0.75): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read selected image'));
      reader.onload = (e) => {
        const img = new Image();
        img.onerror = () => reject(new Error('Failed to load image preview'));
        img.onload = () => {
          let { width, height } = img;
          if (width > maxDim || height > maxDim) {
            if (width > height) {
              height = Math.round((height * maxDim) / width);
              width = maxDim;
            } else {
              width = Math.round((width * maxDim) / height);
              height = maxDim;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(e.target?.result as string);
            return;
          }
          ctx.drawImage(img, 0, 0, width, height);
          const compressed = canvas.toDataURL('image/jpeg', quality);
          resolve(compressed);
        };
        img.src = e.target?.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        const compressedUrl = await compressImage(file, 800, 0.75);
        setPhotoPreview(compressedUrl);
        setScanMessage(null);
      } catch (err) {
        console.warn('Image compression fallback:', err);
        const reader = new FileReader();
        reader.onloadend = () => {
          setPhotoPreview(reader.result as string);
          setScanMessage(null);
        };
        reader.readAsDataURL(file);
      }
    }
  };

  const closeCamera = () => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setIsCameraOpen(false);
  };

  const handleOpenCamera = async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setScanMessage({
        text: 'Camera access is not supported by this browser. Choose a photo from your gallery instead.',
        type: 'error',
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      cameraStreamRef.current = stream;
      setIsCameraOpen(true);
    } catch (error) {
      const errorName = error instanceof DOMException ? error.name : '';
      const message =
        errorName === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access in your browser settings or choose a gallery photo.'
          : errorName === 'NotFoundError'
          ? 'No camera was found on this device. Choose a gallery photo instead.'
          : 'Unable to open the camera. Choose a gallery photo instead.';
      setScanMessage({ text: message, type: 'error' });
    }
  };

  const handleCapturePhoto = () => {
    const video = cameraVideoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0) {
      setScanMessage({ text: 'The camera is not ready yet. Try again in a moment.', type: 'error' });
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) {
      setScanMessage({ text: 'Unable to capture the camera image. Choose a gallery photo instead.', type: 'error' });
      return;
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    setPhotoPreview(canvas.toDataURL('image/jpeg', 0.75));
    closeCamera();
    setScanMessage(null);
  };

  // AI Plate Scanner Trigger
  const handleScanPlate = async (forceDemo: boolean = false, keyOverride?: string) => {
    if (!photoPreview && !forceDemo) return;

    setIsScanning(true);
    setScanMessage(null);

    try {
      const currentSettings = getSettings();
      const apiKey = keyOverride || currentSettings.groq_api_key || currentSettings.openai_api_key || currentSettings.gemini_api_key;

      const response = await fetch('/api/analyze-food-photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: photoPreview,
          apiKey,
          mealHint: meal,
          isDemo: forceDemo,
        }),
      });

      const json = await response.json();

      if (!response.ok || !json.success) {
        if (json.error === 'NO_API_KEY') {
          setShowKeyPrompt(true);
          setScanMessage({
            text: 'OpenAI, Groq, or Gemini API key required to scan plate.',
            type: 'info',
          });
        } else {
          setScanMessage({
            text: json.message || 'Failed to analyze food plate.',
            type: 'error',
          });
        }
        setIsScanning(false);
        return;
      }

      // Success: populate fields with AI findings!
      const data = json.data;
      setItems(data.items);
      setCarbSize(data.carb_size);
      setCarbsG(data.carbs_g);
      setProteinG(data.protein_g);
      setFiberG(data.fiber_g);
      setSugarG(data.sugar_g ?? 0);
      setCalories(data.calories);
      setIsMacrosManuallyEdited(true);
      setShowKeyPrompt(false);

      setScanMessage({
        text: data.explanation || 'Plate analyzed! Macros and food items auto-filled.',
        type: 'success',
      });
    } catch (err) {
      setScanMessage({
        text: (err as Error).message || 'Network error scanning plate.',
        type: 'error',
      });
    } finally {
      setIsScanning(false);
    }
  };

  // AI Text Food & Nutrient Estimator Trigger
  const handleAiEstimate = async (forceDemo: boolean = false, keyOverride?: string) => {
    if (!items.trim() && !forceDemo) {
      setScanMessage({
        text: 'Please enter food items with quantity (e.g. "6 Chapathi, 200g semiya / upma") to estimate.',
        type: 'error',
      });
      return;
    }

    setIsEstimatingAi(true);
    setScanMessage(null);

    try {
      const currentSettings = getSettings();
      const prov = currentSettings.ai_provider || 'auto';

      let apiKey = keyOverride;
      if (!apiKey) {
        if (prov === 'groq') apiKey = currentSettings.groq_api_key;
        else if (prov === 'gemini') apiKey = currentSettings.gemini_api_key;
        else if (prov === 'openai') apiKey = currentSettings.openai_api_key;
        else if (prov === 'anthropic') apiKey = currentSettings.anthropic_api_key;
        else if (prov === 'openrouter') apiKey = currentSettings.openrouter_api_key;
        else if (prov === 'custom') apiKey = currentSettings.custom_ai_api_key;
        else {
          apiKey =
            currentSettings.gemini_api_key ||
            currentSettings.groq_api_key ||
            currentSettings.openai_api_key ||
            currentSettings.anthropic_api_key ||
            currentSettings.openrouter_api_key ||
            currentSettings.custom_ai_api_key;
        }
      }

      const response = await fetch('/api/estimate-food-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: items.trim() || '6 Chapathi, 200g semiya / upma',
          mealHint: meal,
          carbSize,
          apiKey: apiKey || undefined,
          fallbackGeminiKey: currentSettings.gemini_api_key || undefined,
          fallbackGroqKey: currentSettings.groq_api_key || undefined,
          provider: prov,
          model: currentSettings.ai_model || undefined,
          customBaseUrl: currentSettings.ai_custom_base_url || undefined,
          isDemo: forceDemo,
        }),
      });

      const json = await response.json();

      if (!response.ok || !json.success) {
        if (json.error === 'NO_API_KEY') {
          setKeyPromptTarget('text');
          setShowKeyPrompt(true);
          setScanMessage({
            text: 'AI API Key required. Add your Groq (Free & Fast), Google Gemini, OpenAI, Claude, or OpenRouter key.',
            type: 'info',
          });
        } else {
          setScanMessage({
            text: json.message || 'AI estimation failed.',
            type: 'error',
          });
        }
        setIsEstimatingAi(false);
        return;
      }

      // Success: populate Fitness Macros & Nutrients with AI findings!
      const data = json.data;
      if (forceDemo && !items.trim()) {
        setItems(data.items);
      }
      setCarbsG(data.carbs_g);
      setProteinG(data.protein_g);
      setFiberG(data.fiber_g);
      setSugarG(data.sugar_g ?? 0);
      setCalories(data.calories);
      if (data.carb_size) {
        setCarbSize(data.carb_size);
      }
      setIsMacrosManuallyEdited(true);

      if (Array.isArray(data.breakdown) && data.breakdown.length > 0) {
        setAiParsedBreakdown(data.breakdown);
      }
      if (data.explanation) {
        setAiExplanation(data.explanation);
      }

      const providerLabel = data.providerUsed || 'AI';
      setScanMessage({
        text: `✨ ${providerLabel} estimated: ${data.carbs_g}g carbs, ${data.protein_g}g protein, ${data.calories} kcal! Added to Fitness Macros & Nutrients.`,
        type: 'success',
      });
      setShowKeyPrompt(false);
    } catch (err) {
      setScanMessage({
        text: (err as Error).message || 'Network error estimating macros with AI.',
        type: 'error',
      });
    } finally {
      setIsEstimatingAi(false);
    }
  };

  const handleSaveApiKey = () => {
    if (!tempApiKey.trim()) return;
    const cleanKey = tempApiKey.trim();

    let detectedProvider = tempProvider;
    if (detectedProvider === 'auto') {
      if (cleanKey.startsWith('gsk_')) detectedProvider = 'groq';
      else if (cleanKey.startsWith('sk-ant-')) detectedProvider = 'anthropic';
      else if (cleanKey.startsWith('sk-or-')) detectedProvider = 'openrouter';
      else if (cleanKey.startsWith('sk-')) detectedProvider = 'openai';
      else if (cleanKey.startsWith('AIzaSy')) detectedProvider = 'gemini';
      else detectedProvider = 'gemini';
    }

    const updates: Partial<UserSettings> = {
      ai_provider: detectedProvider,
    };
    if (detectedProvider === 'groq') updates.groq_api_key = cleanKey;
    else if (detectedProvider === 'gemini') updates.gemini_api_key = cleanKey;
    else if (detectedProvider === 'openai') updates.openai_api_key = cleanKey;
    else if (detectedProvider === 'anthropic') updates.anthropic_api_key = cleanKey;
    else if (detectedProvider === 'openrouter') updates.openrouter_api_key = cleanKey;
    else if (detectedProvider === 'custom') updates.custom_ai_api_key = cleanKey;

    if (tempCustomModel.trim()) updates.ai_model = tempCustomModel.trim();
    if (tempCustomBaseUrl.trim()) updates.ai_custom_base_url = tempCustomBaseUrl.trim();

    saveSettings(updates);
    setShowKeyPrompt(false);

    if (keyPromptTarget === 'plate') {
      handleScanPlate(false, cleanKey);
    } else {
      handleAiEstimate(false, cleanKey);
    }
  };

  const handleStep = (
    field: 'carbs' | 'protein' | 'fiber' | 'sugar',
    delta: number
  ) => {
    setIsMacrosManuallyEdited(true);
    if (field === 'carbs') {
      const cur = Number(carbsG) || 0;
      const next = Math.max(0, Math.round((cur + delta) * 10) / 10);
      setCarbsG(next);
      setCalories(Math.round(next * 4 + (Number(proteinG) || 0) * 4));
    } else if (field === 'protein') {
      const cur = Number(proteinG) || 0;
      const next = Math.max(0, Math.round((cur + delta) * 10) / 10);
      setProteinG(next);
      setCalories(Math.round((Number(carbsG) || 0) * 4 + next * 4));
    } else if (field === 'fiber') {
      const cur = Number(fiberG) || 0;
      const next = Math.max(0, Math.round((cur + delta) * 10) / 10);
      setFiberG(next);
    } else if (field === 'sugar') {
      const cur = Number(sugarG) || 0;
      const next = Math.max(0, Math.round((cur + delta) * 10) / 10);
      setSugarG(next);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!items.trim()) {
      setScanMessage({
        text: 'Please enter food items (or pick from the quick chips above) to save.',
        type: 'error',
      });
      return;
    }

    try {
      await saveFoodLog({
        id: initialData?.id,
        user_id: initialData?.user_id || getActiveUserId(),
        log_date: initialData?.log_date || dateStr,
        log_time: logTime,
        meal,
        items: items.trim(),
        carb_size: carbSize,
        // AI analyzes the image, but only save the food details & macros, not the heavy picture
        photo_url: null,
        carbs_g: carbsG === '' ? null : Number(carbsG),
        protein_g: proteinG === '' ? null : Number(proteinG),
        fiber_g: fiberG === '' ? null : Number(fiberG),
        sugar_g: sugarG === '' ? null : Number(sugarG),
        sodium_mg: initialData?.sodium_mg ?? null,
        calories: calories === '' ? null : Number(calories),
        note: note.trim() || null,
      });

      onSaved();
      onClose();
    } catch (err) {
      setScanMessage({
        text: `Error saving meal: ${(err as Error).message}`,
        type: 'error',
      });
    }
  };

  const mealOptions: { id: MealType; label: string }[] = [
    { id: 'breakfast', label: 'Breakfast' },
    { id: 'lunch', label: 'Lunch' },
    { id: 'snack', label: 'Snack' },
    { id: 'dinner', label: 'Dinner' },
  ];

  const carbOptions: { id: CarbSize; label: string; desc: string }[] = [
    { id: 'small', label: 'Small', desc: '1–2 items / light' },
    { id: 'medium', label: 'Medium', desc: 'Standard PG meal' },
    { id: 'large', label: 'Large', desc: 'Heavier rice/dosa' },
  ];

  const currentCarbsNum = Number(carbsG) || 0;
  const currentFiberNum = Number(fiberG) || 0;
  const netCarbs = Math.max(0, Math.round((currentCarbsNum - currentFiberNum) * 10) / 10);

  return (
    <div
      className="fixed inset-0 z-[200] flex justify-center bg-surface-container text-on-surface overflow-y-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="min-h-full w-full max-w-4xl flex flex-col overflow-hidden border-x border-white/10"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 flex items-center justify-between px-5 sm:px-6 py-4 border-b border-surface-container-high bg-surface-container/95 backdrop-blur-md shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-tertiary-container/20 text-tertiary border border-tertiary/20 flex items-center justify-center">
              <span className="material-symbols-outlined text-xl">restaurant</span>
            </div>
            <div>
              <h2 className="text-base font-bold text-on-surface">
                {initialData ? 'Edit Food Log' : 'Log Food & Macros'}
              </h2>
              <p className="text-xs text-on-surface-variant">AI plate photo scanner &amp; fitness macros</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close food entry"
            className="w-9 h-9 rounded-full flex items-center justify-center bg-surface-container-high hover:bg-surface-bright text-on-surface-variant hover:text-on-surface transition-colors border border-white/10 cursor-pointer"
            title="Close"
          >
            <span className="material-symbols-outlined text-base">close</span>
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 sm:p-6 pb-36 space-y-4">
          {/* Meal Type Segmented Selector */}
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
              Meal Type
            </label>
            <div className="grid grid-cols-4 gap-1.5 p-1 bg-surface-container-low rounded-2xl border border-white/5">
              {mealOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setMeal(opt.id)}
                  className={`py-2 text-xs font-bold rounded-xl transition-all ${
                    meal === opt.id
                      ? 'bg-primary-container text-on-primary shadow-sm'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* Time Selector */}
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
              Meal Time (IST)
            </label>
            <input
              type="time"
              value={logTime}
              onChange={(e) => setLogTime(e.target.value)}
              className="w-full px-4 py-2.5 bg-surface-container-low border border-white/10 rounded-xl text-sm font-bold text-on-surface focus:outline-none focus:ring-2 focus:ring-primary"
              required
            />
          </div>

          {/* MEAL PHOTO & AI PLATE AUTO-SCANNER */}
          <div className="p-3.5 rounded-2xl bg-surface-container-low/90 border border-white/10 space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-on-surface uppercase tracking-wider flex items-center gap-1.5">
                <span className="material-symbols-outlined text-tertiary text-base">add_a_photo</span>
                <span>Meal Photo &amp; AI Plate Scanner</span>
              </label>
              {photoPreview && (
                <button
                  type="button"
                  onClick={() => handleScanPlate(false)}
                  disabled={isScanning}
                  className="flex items-center gap-1 px-3 py-1 bg-gradient-to-r from-teal-500 to-cyan-500 hover:from-teal-400 hover:to-cyan-400 text-black font-bold text-xs rounded-full shadow-lg transition-all active:scale-95 disabled:opacity-50 cursor-pointer"
                >
                  <span className={`material-symbols-outlined text-sm ${isScanning ? 'animate-spin' : ''}`}>
                    {isScanning ? 'sync' : 'auto_awesome'}
                  </span>
                  <span>{isScanning ? 'Analyzing...' : 'AI Scan Plate'}</span>
                </button>
              )}
            </div>

            {isCameraOpen ? (
              <div className="space-y-2.5">
                <div className="relative w-full overflow-hidden rounded-2xl border border-tertiary/40 bg-black">
                  <video
                    ref={cameraVideoRef}
                    autoPlay
                    muted
                    playsInline
                    className="aspect-[4/3] w-full object-cover"
                  />
                  <div className="pointer-events-none absolute inset-3 rounded-xl border border-white/40" />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCapturePhoto}
                    className="flex-1 rounded-xl bg-tertiary py-2.5 text-xs font-bold text-on-tertiary transition-all hover:bg-tertiary/90 active:scale-95"
                  >
                    <span className="material-symbols-outlined mr-1 align-middle text-base">photo_camera</span>
                    Capture Photo
                  </button>
                  <button
                    type="button"
                    onClick={closeCamera}
                    className="rounded-xl bg-surface-container-high px-4 py-2.5 text-xs font-semibold text-on-surface transition-colors hover:bg-surface-bright"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : photoPreview ? (
              <div className="relative w-full h-44 rounded-2xl overflow-hidden border border-white/15 bg-black/40 group">
                <img src={photoPreview} alt="Meal preview" className="w-full h-full object-cover" />

                {/* Laser scan effect during AI analysis */}
                {isScanning && (
                  <div className="absolute inset-0 bg-primary/20 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2">
                    <div className="w-full h-1 bg-cyan-400 shadow-[0_0_15px_#22d3ee] animate-pulse" />
                    <span className="px-3 py-1 rounded-full bg-black/80 text-cyan-300 text-xs font-bold border border-cyan-400/40">
                      AI Scanning Plate &amp; Estimating Macros...
                    </span>
                  </div>
                )}

                <div className="absolute top-2 right-2 flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setPhotoPreview(null)}
                    disabled={isScanning}
                    className="px-2.5 py-1 bg-black/75 hover:bg-black/90 text-white rounded-full text-xs font-bold transition-colors cursor-pointer"
                  >
                    Remove
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={handleOpenCamera}
                    className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl bg-tertiary/10 border border-tertiary/25 hover:border-tertiary/60 text-tertiary hover:text-on-surface cursor-pointer text-xs font-bold transition-all"
                  >
                    <span className="material-symbols-outlined text-2xl">photo_camera</span>
                    <span>Take Photo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => galleryInputRef.current?.click()}
                    className="flex flex-col items-center justify-center gap-1.5 p-4 rounded-2xl bg-surface-container/60 border border-dashed border-white/15 hover:border-tertiary/50 text-on-surface-variant hover:text-on-surface cursor-pointer text-xs font-bold transition-all"
                  >
                    <span className="material-symbols-outlined text-2xl">photo_library</span>
                    <span>Choose from Gallery</span>
                  </button>
                </div>
                <p className="text-center text-[11px] text-on-surface-variant">
                  AI auto-detects items, carbs, protein, fiber &amp; sugar
                </p>
                <input
                  ref={galleryInputRef}
                  id="food-photo-gallery"
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoSelect}
                  className="sr-only"
                />

                {/* Quick Demo Trigger for testing without a photo */}
                <div className="flex items-center justify-end">
                  <button
                    type="button"
                    onClick={() => handleScanPlate(true)}
                    className="text-[11px] text-tertiary/80 hover:text-tertiary font-semibold flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <span className="material-symbols-outlined text-xs">play_circle</span>
                    <span>Try Demo AI Plate Scan</span>
                  </button>
                </div>
              </div>
            )}

            {/* Scan Message / Toast */}
            {scanMessage && (
              <div
                className={`p-2.5 rounded-xl text-xs flex items-center gap-2 border ${
                  scanMessage.type === 'success'
                    ? 'bg-primary/10 border-primary/30 text-primary'
                    : scanMessage.type === 'error'
                    ? 'bg-error/10 border-error/30 text-error'
                    : 'bg-surface-container-high border-white/10 text-on-surface'
                }`}
              >
                <span className="material-symbols-outlined text-base shrink-0">
                  {scanMessage.type === 'success' ? 'check_circle' : scanMessage.type === 'error' ? 'error' : 'info'}
                </span>
                <span className="leading-tight">{scanMessage.text}</span>
              </div>
            )}

            {/* In-modal Gemini / OpenAI / Groq / Claude API Key prompt */}
            {showKeyPrompt && (
              <div className="p-4 rounded-2xl bg-surface-container border border-teal-500/40 shadow-xl space-y-3 animate-in fade-in">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-teal-300">
                    <span className="material-symbols-outlined text-base">key</span>
                    <span>Enter AI API Key to Estimate Macros</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowKeyPrompt(false)}
                    className="text-on-surface-variant hover:text-on-surface p-1 rounded-full cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-sm">close</span>
                  </button>
                </div>

                <p className="text-[11px] text-on-surface-variant">
                  Feelog uses AI to read food items with quantities and calculate exact carbs, protein, fiber, sugar &amp; calories.
                </p>

                {/* Provider Selector Tabs */}
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 p-1 bg-surface-container-low rounded-xl border border-white/5 text-[10px]">
                  {(
                    [
                      { id: 'auto', label: 'Auto-Detect' },
                      { id: 'groq', label: 'Groq (Fast)' },
                      { id: 'gemini', label: 'Gemini' },
                      { id: 'openai', label: 'OpenAI' },
                      { id: 'anthropic', label: 'Claude' },
                      { id: 'custom', label: 'Custom' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setTempProvider(p.id)}
                      className={`py-1 text-center font-bold rounded-lg transition-all ${
                        tempProvider === p.id
                          ? 'bg-teal-500 text-black shadow-sm'
                          : 'text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                {/* Key Input */}
                <div>
                  <input
                    type="password"
                    value={tempApiKey}
                    onChange={(e) => setTempApiKey(e.target.value)}
                    placeholder={
                      tempProvider === 'groq'
                        ? 'Paste Groq key (starts with gsk_...)'
                        : tempProvider === 'gemini'
                        ? 'Paste Google Gemini key (AIzaSy...)'
                        : tempProvider === 'openai'
                        ? 'Paste OpenAI key (starts with sk-...)'
                        : tempProvider === 'anthropic'
                        ? 'Paste Anthropic key (starts with sk-ant-...)'
                        : 'Paste API Key (gsk_..., AIzaSy..., sk-...)'
                    }
                    className="w-full px-3.5 py-2 rounded-xl bg-surface-container-high border border-white/10 text-xs text-on-surface font-mono focus:outline-none focus:ring-1 focus:ring-teal-400"
                  />
                </div>

                {/* Custom Base URL & Model if Custom selected */}
                {tempProvider === 'custom' && (
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <input
                      type="text"
                      value={tempCustomBaseUrl}
                      onChange={(e) => setTempCustomBaseUrl(e.target.value)}
                      placeholder="Base URL (e.g. https://api.deepseek.com/v1)"
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-container-high border border-white/10 text-xs text-on-surface"
                    />
                    <input
                      type="text"
                      value={tempCustomModel}
                      onChange={(e) => setTempCustomModel(e.target.value)}
                      placeholder="Model name (e.g. deepseek-chat)"
                      className="w-full px-3 py-1.5 rounded-lg bg-surface-container-high border border-white/10 text-xs text-on-surface"
                    />
                  </div>
                )}

                {/* Links to free keys */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-on-surface-variant pt-0.5">
                  <span>Need an API key?</span>
                  <div className="flex items-center gap-2">
                    <a
                      href="https://console.groq.com/keys"
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-400 hover:underline"
                    >
                      Free Groq Key ↗
                    </a>
                    <a
                      href="https://aistudio.google.com/app/apikey"
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-400 hover:underline"
                    >
                      Free Gemini Key ↗
                    </a>
                    <a
                      href="https://platform.openai.com/api-keys"
                      target="_blank"
                      rel="noreferrer"
                      className="text-teal-400 hover:underline"
                    >
                      OpenAI ↗
                    </a>
                  </div>
                </div>

                {/* Actions */}
                <div className="flex items-center gap-2 pt-1 border-t border-white/5">
                  <button
                    type="button"
                    onClick={handleSaveApiKey}
                    disabled={!tempApiKey.trim()}
                    className="flex-1 py-2 rounded-xl bg-gradient-to-r from-teal-400 to-cyan-400 hover:from-teal-300 hover:to-cyan-300 text-black font-bold text-xs shadow transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
                  >
                    {keyPromptTarget === 'plate' ? 'Save & Scan Plate' : 'Save & Estimate Food'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (keyPromptTarget === 'plate') {
                        handleScanPlate(true);
                      } else {
                        handleAiEstimate(true);
                      }
                    }}
                    className="px-3.5 py-2 rounded-xl bg-surface-container-high hover:bg-surface-bright text-on-surface text-xs font-semibold cursor-pointer transition-colors"
                  >
                    Try Demo AI
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Items & Quick Chips */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-on-surface-variant uppercase tracking-wider flex items-center gap-1.5">
                <span>Food Items</span>
                {aiParsedBreakdown && (
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-teal-500/20 text-teal-300 font-bold border border-teal-500/30">
                    ✨ AI Estimated
                  </span>
                )}
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleAiEstimate(false)}
                  disabled={isEstimatingAi || !items.trim()}
                  className="flex items-center gap-1 px-3 py-1 text-xs font-bold rounded-full bg-gradient-to-r from-teal-500/25 to-cyan-500/25 hover:from-teal-500/40 hover:to-cyan-500/40 text-teal-300 border border-teal-500/35 transition-all active:scale-95 disabled:opacity-40 cursor-pointer shadow-sm"
                  title="Estimate macros and nutrients from entered food with AI"
                >
                  <span className={`material-symbols-outlined text-[13px] ${isEstimatingAi ? 'animate-spin' : ''}`}>
                    {isEstimatingAi ? 'sync' : 'auto_awesome'}
                  </span>
                  <span>{isEstimatingAi ? 'Estimating...' : 'AI Auto-Estimate'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIsEditingChips(!isEditingChips)}
                  className="text-[11px] font-semibold text-primary hover:underline flex items-center gap-0.5 cursor-pointer ml-1"
                >
                  <span className="material-symbols-outlined text-[13px]">
                    {isEditingChips ? 'check' : 'edit'}
                  </span>
                  <span>{isEditingChips ? 'Done' : 'Edit chips'}</span>
                </button>
              </div>
            </div>

            <div className="relative mb-2.5">
              <input
                type="text"
                value={items}
                onChange={handleItemsChange}
                placeholder="e.g. 6 Chapathi, 200g semiya / upma or 100g Rice, 3 Egg"
                className="w-full px-4 py-2.5 bg-surface-container-low border border-white/10 rounded-xl text-sm font-medium text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary pr-24"
                required
              />
              {items.trim() && (
                <button
                  type="button"
                  onClick={() => handleAiEstimate(false)}
                  disabled={isEstimatingAi}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-lg bg-teal-500/20 hover:bg-teal-500/30 border border-teal-500/30 text-teal-300 text-xs font-bold flex items-center gap-1 transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
                  title="Use AI to read and estimate entered foods"
                >
                  <span className={`material-symbols-outlined text-xs ${isEstimatingAi ? 'animate-spin' : ''}`}>
                    {isEstimatingAi ? 'sync' : 'auto_awesome'}
                  </span>
                  <span>{isEstimatingAi ? '...' : 'Estimate'}</span>
                </button>
              )}
            </div>

            {/* AI Explanation Insight Banner */}
            {aiExplanation && (
              <div className="mb-2.5 px-3 py-2 rounded-xl bg-teal-500/10 border border-teal-500/25 text-xs text-teal-200 flex items-start justify-between gap-2 animate-fadeIn">
                <div className="flex items-start gap-1.5">
                  <span className="material-symbols-outlined text-sm text-teal-400 shrink-0 mt-0.5">auto_awesome</span>
                  <span className="text-[11px] leading-relaxed text-teal-100">{aiExplanation}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setAiExplanation(null)}
                  className="text-teal-400/60 hover:text-teal-300 shrink-0"
                  title="Dismiss note"
                >
                  <span className="material-symbols-outlined text-xs">close</span>
                </button>
              </div>
            )}

            {/* Recognized Items & Breakdown Badges */}
            {aiParsedBreakdown && aiParsedBreakdown.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 mb-2.5">
                {aiParsedBreakdown.map((detail, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs bg-teal-950/40 border border-teal-500/40 text-on-surface shadow-sm animate-fadeIn"
                  >
                    <span>{detail.icon || '🍽️'}</span>
                    <span className="font-bold text-teal-100">{detail.item}</span>
                    <span className="text-[10px] text-teal-300 font-mono">
                      {detail.carbs_g}g C · {detail.protein_g}g P · {detail.calories} kcal
                    </span>
                    <span className="text-[9px] px-1 rounded bg-teal-500/30 text-teal-300 font-bold">AI</span>
                    <button
                      type="button"
                      onClick={() => handleRemoveItemSegment(detail.item)}
                      className="text-on-surface-variant hover:text-red-400 p-0.5 rounded-full transition-colors cursor-pointer"
                      title={`Remove ${detail.item}`}
                    >
                      <span className="material-symbols-outlined text-[13px] block">close</span>
                    </button>
                  </span>
                ))}
              </div>
            ) : parsedItemDetails.length > 0 ? (
              <div className="flex flex-wrap gap-1.5 mb-2.5">
                {parsedItemDetails.map((detail, idx) => (
                  <span
                    key={idx}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs bg-surface-container-high/90 border border-white/10 text-on-surface shadow-sm"
                  >
                    <span>{detail.icon}</span>
                    <span className="font-bold text-on-surface">{detail.raw}</span>
                    <span className="text-[10px] text-tertiary font-mono">
                      {detail.carbs_g}g C · {detail.protein_g}g P · {detail.calories} kcal
                    </span>
                    <button
                      type="button"
                      onClick={() => handleRemoveItemSegment(detail.raw)}
                      className="text-on-surface-variant hover:text-red-400 p-0.5 rounded-full transition-colors cursor-pointer"
                      title={`Remove ${detail.raw}`}
                    >
                      <span className="material-symbols-outlined text-[13px] block">close</span>
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {/* Quick Chips Mode vs Edit Mode */}
            {!isEditingChips ? (
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {foodChips.map((chip) => {
                    const isSelected = selectedChipForPortion === chip;
                    return (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handleChipClick(chip)}
                        className={`px-3 py-1 text-xs font-medium rounded-full transition-all active:scale-95 cursor-pointer ${
                          isSelected
                            ? 'bg-tertiary text-on-tertiary border border-tertiary shadow-md'
                            : 'bg-tertiary-container/15 border border-tertiary/20 text-tertiary hover:bg-tertiary/25'
                        }`}
                      >
                        + {chip}
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setIsEditingChips(true)}
                    className="px-2.5 py-1 text-xs font-medium bg-surface-container-high border border-white/10 text-on-surface-variant hover:text-on-surface hover:bg-surface-bright rounded-full transition-colors active:scale-95 flex items-center gap-1 cursor-pointer"
                    title="Customize quick food chips"
                  >
                    <span className="material-symbols-outlined text-[13px]">tune</span>
                    <span>Edit chips</span>
                  </button>
                </div>

                {/* Interactive Portion & Weight Selector when a chip is tapped */}
                {selectedChipForPortion && (
                  <div className="mt-2.5 p-3 rounded-2xl bg-tertiary-container/15 border border-tertiary/30 space-y-2 animate-fadeIn">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                        <span>{FOOD_PORTIONS_MAP[selectedChipForPortion.toLowerCase().trim()]?.icon || '🍽️'}</span>
                        <span className="capitalize">
                          {FOOD_PORTIONS_MAP[selectedChipForPortion.toLowerCase().trim()]?.label || selectedChipForPortion}
                        </span>
                        <span className="text-[11px] font-normal text-tertiary">— Select weight or quantity:</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedChipForPortion(null);
                          setCustomPortionInput('');
                        }}
                        className="text-on-surface-variant hover:text-on-surface p-0.5 rounded-full cursor-pointer"
                        title="Cancel"
                      >
                        <span className="material-symbols-outlined text-[14px] block">close</span>
                      </button>
                    </div>

                    {/* Quick Preset Portions */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        FOOD_PORTIONS_MAP[selectedChipForPortion.toLowerCase().trim()]?.quickPortions || [
                          { label: '50g', value: `50g ${selectedChipForPortion}`, isWeight: true },
                          { label: '100g', value: `100g ${selectedChipForPortion}`, isWeight: true },
                          { label: '150g', value: `150g ${selectedChipForPortion}`, isWeight: true },
                          { label: '200g', value: `200g ${selectedChipForPortion}`, isWeight: true },
                          { label: '1 serving', value: `1 ${selectedChipForPortion}` },
                        ]
                      ).map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => handleAppendPortion(p.value)}
                          className="px-3 py-1 text-xs font-semibold rounded-lg bg-surface-container-high hover:bg-tertiary hover:text-on-tertiary text-on-surface transition-all active:scale-95 border border-white/10 cursor-pointer shadow-sm"
                        >
                          + {p.label}
                        </button>
                      ))}
                    </div>

                    {/* Custom Weight / Quantity Form */}
                    <div className="flex items-center gap-2 pt-1.5 border-t border-white/5">
                      <input
                        type="text"
                        value={customPortionInput}
                        onChange={(e) => setCustomPortionInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            if (customPortionInput.trim()) {
                              const label =
                                FOOD_PORTIONS_MAP[selectedChipForPortion.toLowerCase().trim()]?.label ||
                                selectedChipForPortion;
                              handleAppendPortion(`${customPortionInput.trim()} ${label}`);
                            }
                          }
                        }}
                        placeholder='Custom weight or quantity (e.g. "120g", "3", "250ml")...'
                        className="flex-1 px-3 py-1.5 bg-surface-container-lowest border border-white/10 rounded-xl text-xs text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-tertiary"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          if (customPortionInput.trim()) {
                            const label =
                              FOOD_PORTIONS_MAP[selectedChipForPortion.toLowerCase().trim()]?.label ||
                              selectedChipForPortion;
                            handleAppendPortion(`${customPortionInput.trim()} ${label}`);
                          }
                        }}
                        className="px-3.5 py-1.5 bg-tertiary text-on-tertiary text-xs font-bold rounded-xl hover:opacity-90 active:scale-95 cursor-pointer shadow"
                      >
                        Add
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAppendPortion(selectedChipForPortion)}
                        className="px-2 py-1 text-[11px] text-on-surface-variant hover:text-on-surface underline cursor-pointer"
                      >
                        Just add name
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 rounded-2xl bg-surface-container-high/60 border border-primary/25 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-on-surface flex items-center gap-1.5">
                    <span className="material-symbols-outlined text-primary text-sm">tune</span>
                    Customize Quick Food Chips
                  </span>
                  <button
                    type="button"
                    onClick={handleResetChips}
                    className="text-[11px] text-on-surface-variant hover:text-tertiary flex items-center gap-0.5 cursor-pointer font-medium transition-colors"
                  >
                    <span className="material-symbols-outlined text-[13px]">restart_alt</span>
                    <span>Reset defaults</span>
                  </button>
                </div>

                {/* Chips with remove buttons */}
                <div className="flex flex-wrap gap-1.5 max-h-36 overflow-y-auto pr-1">
                  {foodChips.map((chip) => (
                    <span
                      key={chip}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium bg-tertiary-container/30 border border-tertiary/40 text-on-surface rounded-full shadow-sm"
                    >
                      <span>{chip}</span>
                      <button
                        type="button"
                        onClick={() => handleRemoveChip(chip)}
                        className="hover:text-red-400 text-on-surface-variant hover:bg-white/10 p-0.5 rounded-full transition-colors cursor-pointer"
                        title={`Remove ${chip}`}
                      >
                        <span className="material-symbols-outlined text-[13px] block">close</span>
                      </button>
                    </span>
                  ))}
                </div>

                {/* Add new chip inline */}
                <div className="flex items-center gap-2 pt-1 border-t border-white/5">
                  <input
                    type="text"
                    value={newChipInput}
                    onChange={(e) => setNewChipInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddChip();
                      }
                    }}
                    placeholder="Type food name (e.g. oats, upma, salad)..."
                    className="flex-1 px-3 py-1.5 bg-surface-container-lowest border border-white/10 rounded-xl text-xs text-on-surface placeholder:text-outline focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                  <button
                    type="button"
                    onClick={handleAddChip}
                    className="px-3.5 py-1.5 bg-primary-container text-on-primary font-bold text-xs rounded-xl hover:bg-primary transition-all active:scale-95 cursor-pointer shadow"
                  >
                    + Add
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingChips(false)}
                    className="px-3 py-1.5 bg-surface-container-highest text-on-surface text-xs font-semibold rounded-xl hover:bg-surface-bright transition-all cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Carb Size Segmented */}
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
              Carb Density Portion
            </label>
            <div className="grid grid-cols-3 gap-2">
              {carbOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => handleCarbSizeChange(opt.id)}
                  className={`p-3 rounded-2xl border text-left transition-all ${
                    carbSize === opt.id
                      ? 'border-tertiary bg-tertiary-container/20 text-on-surface shadow-md'
                      : 'border-white/5 bg-surface-container-low text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  <div className="text-xs font-bold text-on-surface">{opt.label}</div>
                  <div className="text-[10px] text-on-surface-variant mt-0.5">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* FITNESS & NUTRITION MACRO CALCULATOR SECTION */}
          <div className="p-4 rounded-2xl bg-surface-container-low/90 border border-white/10 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="material-symbols-outlined text-secondary text-base">monitor_weight</span>
                <span className="text-xs font-bold text-on-surface uppercase tracking-wider">
                  Fitness Macros &amp; Nutrients
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setKeyPromptTarget('text');
                    setShowKeyPrompt(true);
                  }}
                  className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-on-surface-variant hover:text-on-surface bg-surface-container hover:bg-surface-bright border border-white/10 rounded-full transition-all cursor-pointer"
                  title="Configure AI API Key (Groq, Gemini, OpenAI, Claude, OpenRouter)"
                >
                  <span className="material-symbols-outlined text-xs">key</span>
                  <span>AI Key</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAiEstimate(false)}
                  disabled={isEstimatingAi || !items.trim()}
                  className="flex items-center gap-1 px-3 py-1 text-[11px] font-bold text-black bg-gradient-to-r from-teal-400 to-cyan-400 hover:from-teal-300 hover:to-cyan-300 rounded-full shadow-md transition-all active:scale-95 disabled:opacity-40 cursor-pointer"
                  title="Use AI to read entered food and quantity and estimate fitness macros"
                >
                  <span className={`material-symbols-outlined text-xs ${isEstimatingAi ? 'animate-spin' : ''}`}>
                    {isEstimatingAi ? 'sync' : 'auto_awesome'}
                  </span>
                  <span>{isEstimatingAi ? 'AI Estimating...' : 'Auto-Estimate'}</span>
                </button>
                <button
                  type="button"
                  onClick={handleForceRecalculate}
                  className="p-1 text-on-surface-variant hover:text-on-surface hover:bg-white/10 rounded-full transition-colors cursor-pointer"
                  title="Recalculate using offline formula"
                >
                  <span className="material-symbols-outlined text-sm block">refresh</span>
                </button>
              </div>
            </div>

            {/* Live Net Carb & Calorie Banner */}
            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-container border border-white/5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-on-surface-variant">Net Carbs:</span>
                <span className="font-bold text-primary px-2 py-0.5 rounded-full bg-primary/10 border border-primary/20">
                  {netCarbs}g
                </span>
                <span className="text-[10px] text-outline hidden sm:inline">(Total Carbs − Fiber)</span>
              </div>
              <div className="flex items-center gap-1.5 text-on-surface-variant">
                <span className="text-[11px]">Est. Energy:</span>
                <span className="font-bold text-on-surface">
                  {calories !== '' ? `${calories} kcal` : '—'}
                </span>
              </div>
            </div>

            {/* 4-Macro Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {/* Carbs */}
              <div className="p-2.5 rounded-xl bg-surface-container border border-white/5 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-bold text-primary">🍞 Carbs</span>
                  <span className="text-[10px] text-on-surface-variant">g</span>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={carbsG}
                  onChange={(e) => {
                    setIsMacrosManuallyEdited(true);
                    setCarbsG(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)));
                  }}
                  className="w-full bg-surface-container-high px-2 py-1 rounded-lg text-sm font-bold text-on-surface text-center focus:outline-none focus:ring-1 focus:ring-primary mb-1.5"
                  placeholder="0"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => handleStep('carbs', -5)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStep('carbs', 5)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    +5
                  </button>
                </div>
              </div>

              {/* Protein */}
              <div className="p-2.5 rounded-xl bg-surface-container border border-white/5 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-bold text-secondary">🍗 Protein</span>
                  <span className="text-[10px] text-on-surface-variant">g</span>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={proteinG}
                  onChange={(e) => {
                    setIsMacrosManuallyEdited(true);
                    setProteinG(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)));
                  }}
                  className="w-full bg-surface-container-high px-2 py-1 rounded-lg text-sm font-bold text-on-surface text-center focus:outline-none focus:ring-1 focus:ring-secondary mb-1.5"
                  placeholder="0"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => handleStep('protein', -5)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    -5
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStep('protein', 5)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    +5
                  </button>
                </div>
              </div>

              {/* Fiber */}
              <div className="p-2.5 rounded-xl bg-surface-container border border-white/5 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-bold text-tertiary">🥗 Fiber</span>
                  <span className="text-[10px] text-on-surface-variant">g</span>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={fiberG}
                  onChange={(e) => {
                    setIsMacrosManuallyEdited(true);
                    setFiberG(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)));
                  }}
                  className="w-full bg-surface-container-high px-2 py-1 rounded-lg text-sm font-bold text-on-surface text-center focus:outline-none focus:ring-1 focus:ring-tertiary mb-1.5"
                  placeholder="0"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => handleStep('fiber', -2)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    -2
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStep('fiber', 2)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    +2
                  </button>
                </div>
              </div>

              {/* Sugar */}
              <div className="p-2.5 rounded-xl bg-surface-container border border-white/5 flex flex-col justify-between">
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-bold text-pink-400">🍭 Sugar</span>
                  <span className="text-[10px] text-on-surface-variant">g</span>
                </div>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={sugarG}
                  onChange={(e) => {
                    setIsMacrosManuallyEdited(true);
                    setSugarG(e.target.value === '' ? '' : Math.max(0, Number(e.target.value)));
                  }}
                  className="w-full bg-surface-container-high px-2 py-1 rounded-lg text-sm font-bold text-on-surface text-center focus:outline-none focus:ring-1 focus:ring-pink-400 mb-1.5"
                  placeholder="0"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => handleStep('sugar', -1)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    -1
                  </button>
                  <button
                    type="button"
                    onClick={() => handleStep('sugar', 1)}
                    className="flex-1 py-0.5 rounded bg-surface-container-high hover:bg-surface-bright text-[10px] font-bold text-on-surface-variant text-center active:scale-95 cursor-pointer"
                  >
                    +1
                  </button>
                </div>
              </div>
            </div>

            <p className="text-[10px] text-on-surface-variant/80">
              💡 Calibrated for PG/South Indian meals. Helps with insulin timing, delayed protein absorption, and runner hydration.
            </p>
          </div>

          {/* Note Input */}
          <div>
            <label className="block text-xs font-semibold text-on-surface-variant uppercase tracking-wider mb-2">
              Notes (Optional)
            </label>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. PG Mess spicy sambar, late dinner"
              className="w-full px-4 py-2.5 bg-surface-container-low border border-white/10 rounded-xl text-sm text-on-surface placeholder:text-outline focus:outline-none focus:ring-2 focus:ring-primary"
            />
          </div>

          <div className="fixed bottom-0 left-1/2 z-20 w-full max-w-4xl -translate-x-1/2 border-t border-white/10 bg-surface-container/95 px-5 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] backdrop-blur-md flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-3 rounded-full bg-surface-container-high hover:bg-surface-bright text-on-surface font-semibold text-xs sm:text-sm transition-all border border-white/10 active:scale-95 cursor-pointer text-center"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="flex-[2] py-3 rounded-full bg-primary-container text-on-primary font-bold text-xs sm:text-sm shadow-lg hover:bg-primary transition-all active:scale-95 cursor-pointer"
            >
              {initialData ? 'Update Food & Macros' : 'Save Food & Macros'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
