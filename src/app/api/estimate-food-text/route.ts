import { NextRequest, NextResponse } from 'next/server';
import { FoodTextEstimateResult, FoodTextEstimateItemBreakdown, CarbSize } from '@/types';

const SYSTEM_PROMPT = `You are an expert clinical diabetes educator and sports dietitian specializing in precision carbohydrate counting and fitness macronutrient estimation for Type 1 Diabetes and athletic performance.

The user will provide a text description of the food items they entered with quantities or weights (e.g., "6 Chapathi, 200g semiya / upma", "150g steamed rice, 1 cup sambar, 1 boiled egg", "2 parathas with 100g curd").

Guidelines for Clinical & Nutritional Accuracy:
1. Support all Indian foods (South Indian, North Indian, PG hostel meals: Chapathi/Roti, Dosa, Idly, Semiya Upma, Poha, Biryani, Pongal, Vada, Sambar, Rasam, Curd, Paneer, Dal, Chicken Curry, etc.) as well as western, sports and international foods (oats, peanut butter, protein shake, etc.).
2. When quantity is given in grams or ml (e.g. "200g semiya / upma"), calculate nutrition strictly for that cooked weight.
3. When count is given (e.g. "6 Chapathi"), calculate based on standard home/PG portions (~30g dry whole wheat atta per chapathi = ~18g carbs, 3.2g protein, 105 kcal each; so 6 chapathis = ~108g carbs, ~19g protein, ~630 kcal).
4. Compute totals:
   - carbs_g: Total carbohydrates in grams
   - protein_g: Total protein in grams
   - fiber_g: Dietary fiber in grams
   - sugar_g: Sugars in grams
   - sodium_mg: Estimated sodium in mg
   - calories: Total energy in kcal (approximately carbs*4 + protein*4 + fat*9)
5. Classify carb_size:
   - "small": under 35g carbs
   - "medium": 35g to 75g carbs
   - "large": over 75g carbs
6. Provide an item-by-item breakdown array matching each component in the input with its individual macros and an appropriate single food emoji icon.
7. Provide a concise, friendly 1-2 sentence clinical explanation of the meal's glycemic impact, fiber buffer, or insulin timing insight.

Respond STRICTLY in valid JSON matching this schema:
{
  "items": string,
  "carb_size": "small" | "medium" | "large",
  "carbs_g": number,
  "protein_g": number,
  "fiber_g": number,
  "sugar_g": number,
  "sodium_mg": number,
  "calories": number,
  "explanation": string,
  "breakdown": [
    {
      "item": string,
      "displayName": string,
      "quantity": string,
      "carbs_g": number,
      "protein_g": number,
      "fiber_g": number,
      "sugar_g": number,
      "calories": number,
      "icon": string
    }
  ]
}`;

function cleanJsonContent(rawText: string): string {
  let cleaned = rawText.trim();
  // Strip markdown code fences if present (```json ... ```)
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return cleaned;
}

function formatResult(
  parsed: Partial<FoodTextEstimateResult>,
  inputItems: string,
  provider?: string,
  model?: string
): FoodTextEstimateResult {
  const cleanCarbs = Math.max(0, Math.round(Number(parsed.carbs_g ?? 0) * 10) / 10);
  const cleanProtein = Math.max(0, Math.round(Number(parsed.protein_g ?? 0) * 10) / 10);
  const cleanFiber = Math.max(0, Math.round(Number(parsed.fiber_g ?? 0) * 10) / 10);
  const cleanSugar = Math.max(0, Math.round(Number(parsed.sugar_g ?? 0) * 10) / 10);
  const cleanSodium = Math.max(0, Math.round(Number(parsed.sodium_mg ?? 0)));
  const cleanCalories =
    Number(parsed.calories) > 0
      ? Math.round(Number(parsed.calories))
      : Math.round(cleanCarbs * 4 + cleanProtein * 4);

  let cleanSize: CarbSize = 'medium';
  if (parsed.carb_size === 'small' || parsed.carb_size === 'medium' || parsed.carb_size === 'large') {
    cleanSize = parsed.carb_size;
  } else {
    cleanSize = cleanCarbs > 75 ? 'large' : cleanCarbs > 35 ? 'medium' : 'small';
  }

  const rawBreakdown = Array.isArray(parsed.breakdown) ? parsed.breakdown : [];
  const cleanBreakdown: FoodTextEstimateItemBreakdown[] = rawBreakdown.map((item, idx) => ({
    item: item.item?.trim() || `Item ${idx + 1}`,
    displayName: item.displayName?.trim() || item.item?.trim() || `Item ${idx + 1}`,
    quantity: item.quantity?.trim() || '',
    carbs_g: Math.max(0, Math.round(Number(item.carbs_g ?? 0) * 10) / 10),
    protein_g: Math.max(0, Math.round(Number(item.protein_g ?? 0) * 10) / 10),
    fiber_g: Math.max(0, Math.round(Number(item.fiber_g ?? 0) * 10) / 10),
    sugar_g: Math.max(0, Math.round(Number(item.sugar_g ?? 0) * 10) / 10),
    calories: Math.max(0, Math.round(Number(item.calories ?? 0))),
    icon: item.icon?.trim() || '🍽️',
  }));

  return {
    items: parsed.items?.trim() || inputItems.trim(),
    carb_size: cleanSize,
    carbs_g: cleanCarbs,
    protein_g: cleanProtein,
    fiber_g: cleanFiber,
    sugar_g: cleanSugar,
    sodium_mg: cleanSodium,
    calories: cleanCalories,
    explanation:
      parsed.explanation?.trim() ||
      `AI estimated nutrition for ${inputItems.trim()}: ${cleanCarbs}g carbs, ${cleanProtein}g protein, ${cleanCalories} kcal.`,
    breakdown: cleanBreakdown,
    providerUsed: provider,
    modelUsed: model,
  };
}

async function executeGroq(
  apiKey: string,
  items: string,
  mealHint?: string,
  configuredModel?: string
): Promise<{ result: FoodTextEstimateResult; model: string }> {
  const models = [
    configuredModel,
    'llama-3.3-70b-versatile',
    'llama-3.1-8b-instant',
    'qwen/qwen3.8-27b',
    'mixtral-8x7b-32768',
  ].filter(Boolean) as string[];

  let lastError = 'Groq did not return a response.';

  for (const model of models) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            {
              role: 'user',
              content: `Please read and estimate the exact fitness macros & nutrients for this food entered by the user: "${items}". (Meal type: ${mealHint || 'meal'}). Return the JSON schema.`,
            },
          ],
          response_format: { type: 'json_object' },
          temperature: 0.1,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const content = data.choices?.[0]?.message?.content;
        if (!content) throw new Error('Empty response from Groq.');
        const parsed = JSON.parse(cleanJsonContent(content));
        return { result: formatResult(parsed, items, 'Groq', model), model };
      }

      const errText = await res.text();
      try {
        const parsedErr = JSON.parse(errText);
        lastError = parsedErr.error?.message || errText;
      } catch {
        lastError = errText || `Groq HTTP ${res.status}`;
      }

      const lowerErr = lastError.toLowerCase();
      const canRetry =
        res.status === 404 ||
        res.status === 400 ||
        lowerErr.includes('model') ||
        lowerErr.includes('deprecated') ||
        lowerErr.includes('decommissioned');
      if (!canRetry) break;
    } catch (e) {
      lastError = (e as Error).message;
    }
  }

  throw new Error(`Groq estimation failed: ${lastError}`);
}

async function executeGemini(
  apiKey: string,
  items: string,
  mealHint?: string,
  configuredModel?: string
): Promise<{ result: FoodTextEstimateResult; model: string }> {
  const models = [
    configuredModel,
    'gemini-2.5-flash',
    'gemini-1.5-flash',
    'gemini-2.0-flash',
  ].filter(Boolean) as string[];

  let lastError = 'Google Gemini did not return a response.';

  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: SYSTEM_PROMPT },
                {
                  text: `Please read and estimate the exact fitness macros & nutrients for this food entered by the user: "${items}". (Meal type: ${mealHint || 'meal'}). Return valid JSON.`,
                },
              ],
            },
          ],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.1,
          },
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const content = data.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!content) throw new Error('No candidate content received from Gemini.');
        const parsed = JSON.parse(cleanJsonContent(content));
        return { result: formatResult(parsed, items, 'Google Gemini', model), model };
      }

      const errText = await res.text();
      try {
        const parsedErr = JSON.parse(errText);
        lastError = parsedErr.error?.message || errText;
      } catch {
        lastError = errText || `Gemini HTTP ${res.status}`;
      }

      if (res.status === 404 || lastError.toLowerCase().includes('not found')) {
        continue;
      } else {
        break;
      }
    } catch (e) {
      lastError = (e as Error).message;
    }
  }

  throw new Error(`Gemini estimation failed: ${lastError}`);
}

async function executeOpenAi(
  apiKey: string,
  items: string,
  mealHint?: string,
  configuredModel?: string,
  customBaseUrl?: string
): Promise<{ result: FoodTextEstimateResult; model: string }> {
  const model = configuredModel || 'gpt-4o-mini';
  const baseUrl = (customBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Please read and estimate the exact fitness macros & nutrients for this food entered by the user: "${items}". (Meal type: ${mealHint || 'meal'}). Return the JSON schema.`,
        },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    let errMsg = `OpenAI API HTTP ${res.status}`;
    try {
      const parsedErr = JSON.parse(errText);
      errMsg = parsedErr.error?.message || errMsg;
    } catch {
      errMsg = errText || errMsg;
    }

    const lower = errMsg.toLowerCase();
    if (
      res.status === 429 ||
      lower.includes('credit') ||
      lower.includes('quota') ||
      lower.includes('billing')
    ) {
      errMsg = `OpenAI Credit Balance Exhausted ($0.00 prepaid balance). OpenAI API requires purchasing prepaid credits at platform.openai.com/settings/organization/billing. Because OpenAI rejected the request at the gateway, 0 tokens were consumed. Tip: Switch Preferred AI Provider to Google Gemini or Groq to use AI 100% free with no prepaid credits!`;
    }
    throw new Error(errMsg);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('No content returned from OpenAI.');
  const parsed = JSON.parse(cleanJsonContent(content));
  const providerLabel = customBaseUrl ? 'Custom AI' : 'OpenAI';
  return { result: formatResult(parsed, items, providerLabel, model), model };
}

async function executeAnthropic(
  apiKey: string,
  items: string,
  mealHint?: string,
  configuredModel?: string
): Promise<{ result: FoodTextEstimateResult; model: string }> {
  const model = configuredModel || 'claude-3-5-haiku-20241022';
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      system: SYSTEM_PROMPT,
      messages: [
        {
          role: 'user',
          content: `Please read and estimate the exact fitness macros & nutrients for this food entered by the user: "${items}". (Meal type: ${mealHint || 'meal'}). Respond ONLY with valid JSON.`,
        },
      ],
      temperature: 0.1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    let errMsg = `Anthropic API HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      errMsg = parsed.error?.message || errMsg;
    } catch {
      errMsg = errText || errMsg;
    }
    throw new Error(errMsg);
  }

  const data = await res.json();
  const content = data.content?.[0]?.text;
  if (!content) throw new Error('No text returned from Anthropic.');
  const parsed = JSON.parse(cleanJsonContent(content));
  return { result: formatResult(parsed, items, 'Anthropic Claude', model), model };
}

async function executeOpenRouter(
  apiKey: string,
  items: string,
  mealHint?: string,
  configuredModel?: string
): Promise<{ result: FoodTextEstimateResult; model: string }> {
  const model = configuredModel || 'meta-llama/llama-3.3-70b-instruct';
  const res = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://feelog-t1d.app',
      'X-Title': 'Feelog T1D Companion',
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: `Please read and estimate the exact fitness macros & nutrients for this food entered by the user: "${items}". (Meal type: ${mealHint || 'meal'}). Return valid JSON.`,
        },
      ],
      response_format: { type: 'json_object' },
      temperature: 0.1,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    let errMsg = `OpenRouter API HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(errText);
      errMsg = parsed.error?.message || errMsg;
    } catch {
      errMsg = errText || errMsg;
    }
    throw new Error(errMsg);
  }

  const data = await res.json();
  const content = data.choices?.[0]?.message?.content;
  if (!content) throw new Error('No content returned from OpenRouter.');
  const parsed = JSON.parse(cleanJsonContent(content));
  return { result: formatResult(parsed, items, 'OpenRouter', model), model };
}

function generateDemoEstimate(itemsText: string): FoodTextEstimateResult {
  const lower = itemsText.toLowerCase();

  // If user enters chapathi and upma/semiya as shown in user's image
  if (lower.includes('chapathi') && (lower.includes('semiya') || lower.includes('upma'))) {
    return {
      items: itemsText,
      carb_size: 'large',
      carbs_g: 153.4,
      protein_g: 26.4,
      fiber_g: 17.3,
      sugar_g: 6.3,
      sodium_mg: 820,
      calories: 898,
      explanation: '✨ AI Estimated: 6 Chapathis (whole wheat) + 200g semiya upma. High complex carbohydrate density with good fiber buffer.',
      breakdown: [
        {
          item: '6 Chapathi',
          displayName: 'Chapathi',
          quantity: '6 pieces',
          carbs_g: 109.4,
          protein_g: 19.4,
          fiber_g: 13.2,
          sugar_g: 4.8,
          calories: 638,
          icon: '🫓',
        },
        {
          item: '200g semiya / upma',
          displayName: 'Semiya Upma',
          quantity: '200g',
          carbs_g: 44.0,
          protein_g: 7.0,
          fiber_g: 4.1,
          sugar_g: 1.5,
          calories: 260,
          icon: '🥣',
        },
      ],
      providerUsed: 'Demo AI Mode',
      modelUsed: 'clinical-nutrition-v1',
    };
  }

  // General demo estimate
  return {
    items: itemsText,
    carb_size: 'medium',
    carbs_g: 58.0,
    protein_g: 14.5,
    fiber_g: 6.2,
    sugar_g: 4.0,
    sodium_mg: 540,
    calories: 420,
    explanation: `✨ AI Estimated nutrients for "${itemsText}". Balanced macronutrient profile with moderate carbs and fiber.`,
    breakdown: [
      {
        item: itemsText,
        displayName: itemsText,
        quantity: '1 serving',
        carbs_g: 58.0,
        protein_g: 14.5,
        fiber_g: 6.2,
        sugar_g: 4.0,
        calories: 420,
        icon: '🍽️',
      },
    ],
    providerUsed: 'Demo AI Mode',
    modelUsed: 'clinical-nutrition-v1',
  };
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      items,
      mealHint,
      apiKey,
      fallbackGeminiKey,
      fallbackGroqKey,
      provider,
      model,
      customBaseUrl,
      isDemo,
    } = body as {
      items?: string;
      mealHint?: string;
      carbSize?: CarbSize;
      apiKey?: string;
      fallbackGeminiKey?: string;
      fallbackGroqKey?: string;
      provider?: 'auto' | 'groq' | 'gemini' | 'openai' | 'anthropic' | 'openrouter' | 'custom';
      model?: string;
      customBaseUrl?: string;
      isDemo?: boolean;
    };

    if (!items || !items.trim()) {
      return NextResponse.json(
        { success: false, error: 'NO_ITEMS', message: 'Please enter food items and quantity to estimate.' },
        { status: 400 }
      );
    }

    if (isDemo) {
      return NextResponse.json({ success: true, data: generateDemoEstimate(items) });
    }

    const cleanInputKey = apiKey?.trim();

    // Determine active key & provider
    const isGroq = (k?: string) => Boolean(k && k.startsWith('gsk_'));
    const isAnthropic = (k?: string) => Boolean(k && k.startsWith('sk-ant-'));
    const isOpenRouter = (k?: string) => Boolean(k && k.startsWith('sk-or-'));
    const isOpenAi = (k?: string) => Boolean(k && k.startsWith('sk-') && !isAnthropic(k) && !isOpenRouter(k));

    const activeKey = cleanInputKey;
    let chosenProvider = provider || 'auto';

    // If client supplied an explicit key:
    if (activeKey) {
      if (chosenProvider === 'auto') {
        if (isGroq(activeKey)) chosenProvider = 'groq';
        else if (isAnthropic(activeKey)) chosenProvider = 'anthropic';
        else if (isOpenRouter(activeKey)) chosenProvider = 'openrouter';
        else if (isOpenAi(activeKey)) chosenProvider = 'openai';
        else if (customBaseUrl) chosenProvider = 'custom';
        else chosenProvider = 'gemini';
      }

      try {
        if (chosenProvider === 'groq') {
          const { result } = await executeGroq(activeKey, items, mealHint, model);
          return NextResponse.json({ success: true, data: result });
        } else if (chosenProvider === 'gemini') {
          const { result } = await executeGemini(activeKey, items, mealHint, model);
          return NextResponse.json({ success: true, data: result });
        } else if (chosenProvider === 'anthropic') {
          const { result } = await executeAnthropic(activeKey, items, mealHint, model);
          return NextResponse.json({ success: true, data: result });
        } else if (chosenProvider === 'openrouter') {
          const { result } = await executeOpenRouter(activeKey, items, mealHint, model);
          return NextResponse.json({ success: true, data: result });
        } else {
          // openai or custom
          try {
            const { result } = await executeOpenAi(activeKey, items, mealHint, model, customBaseUrl);
            return NextResponse.json({ success: true, data: result });
          } catch (openAiErr) {
            const errStr = (openAiErr as Error).message || '';
            const isCreditExhausted =
              errStr.toLowerCase().includes('credit') ||
              errStr.toLowerCase().includes('quota') ||
              errStr.toLowerCase().includes('billing') ||
              errStr.includes('429');

            // If credit is exhausted and fallback Gemini or Groq key exists, automatically fall back!
            const geminiFallback =
              fallbackGeminiKey?.trim() ||
              process.env.GEMINI_API_KEY?.trim() ||
              process.env.GOOGLE_API_KEY?.trim();
            const groqFallback = fallbackGroqKey?.trim() || process.env.GROQ_API_KEY?.trim();

            if (isCreditExhausted && geminiFallback) {
              try {
                const { result } = await executeGemini(geminiFallback, items, mealHint);
                result.explanation = `✨ ${result.explanation} (Note: OpenAI credit balance was $0.00; automatically completed via Google Gemini Free Tier).`;
                return NextResponse.json({ success: true, data: result });
              } catch {
                // proceed
              }
            }

            if (isCreditExhausted && groqFallback) {
              try {
                const { result } = await executeGroq(groqFallback, items, mealHint);
                result.explanation = `✨ ${result.explanation} (Note: OpenAI credit balance was $0.00; automatically completed via Groq Free Tier).`;
                return NextResponse.json({ success: true, data: result });
              } catch {
                // proceed
              }
            }

            throw openAiErr;
          }
        }
      } catch (err) {
        return NextResponse.json(
          { success: false, error: 'ESTIMATE_FAILED', message: (err as Error).message },
          { status: 502 }
        );
      }
    }

    // PATH 2: Check server environment variables (.env.local / production)
    const serverGroqKey =
      process.env.GROQ_API_KEY?.trim() ||
      (process.env.OPENAI_API_KEY?.trim().startsWith('gsk_') ? process.env.OPENAI_API_KEY.trim() : undefined);
    const serverGeminiKey =
      process.env.GEMINI_API_KEY?.trim() ||
      process.env.GOOGLE_API_KEY?.trim() ||
      process.env.NEXT_PUBLIC_GEMINI_API_KEY?.trim();
    const serverOpenAiKey =
      process.env.OPENAI_API_KEY?.trim().startsWith('sk-') ? process.env.OPENAI_API_KEY.trim() : undefined;
    const serverAnthropicKey = process.env.ANTHROPIC_API_KEY?.trim();
    const serverOpenRouterKey = process.env.OPENROUTER_API_KEY?.trim();

    if (!serverGroqKey && !serverGeminiKey && !serverOpenAiKey && !serverAnthropicKey && !serverOpenRouterKey) {
      return NextResponse.json(
        {
          success: false,
          error: 'NO_API_KEY',
          message:
            'AI API key required. Add your Groq (gsk_...), Gemini (AIzaSy...), OpenAI (sk-...), Claude (sk-ant-...), or OpenRouter key in Settings or click enter key below.',
        },
        { status: 401 }
      );
    }

    let lastError = '';

    // 1. Try Groq if server key exists
    if (serverGroqKey) {
      try {
        const { result } = await executeGroq(serverGroqKey, items, mealHint, model || process.env.GROQ_MODEL?.trim());
        return NextResponse.json({ success: true, data: result });
      } catch (err) {
        lastError = `Groq: ${(err as Error).message}`;
        console.warn(`${lastError}. Trying secondary provider...`);
      }
    }

    // 2. Try Gemini if server key exists
    if (serverGeminiKey) {
      try {
        const { result } = await executeGemini(serverGeminiKey, items, mealHint, model || process.env.GEMINI_MODEL?.trim());
        return NextResponse.json({ success: true, data: result });
      } catch (err) {
        lastError = `Gemini: ${(err as Error).message}`;
        console.warn(`${lastError}. Trying secondary provider...`);
      }
    }

    // 3. Try OpenAI if server key exists
    if (serverOpenAiKey) {
      try {
        const { result } = await executeOpenAi(serverOpenAiKey, items, mealHint, model || process.env.OPENAI_MODEL?.trim());
        return NextResponse.json({ success: true, data: result });
      } catch (err) {
        lastError = `OpenAI: ${(err as Error).message}`;
      }
    }

    // 4. Try Anthropic
    if (serverAnthropicKey) {
      try {
        const { result } = await executeAnthropic(serverAnthropicKey, items, mealHint, model);
        return NextResponse.json({ success: true, data: result });
      } catch (err) {
        lastError = `Anthropic: ${(err as Error).message}`;
      }
    }

    // 5. Try OpenRouter
    if (serverOpenRouterKey) {
      try {
        const { result } = await executeOpenRouter(serverOpenRouterKey, items, mealHint, model);
        return NextResponse.json({ success: true, data: result });
      } catch (err) {
        lastError = `OpenRouter: ${(err as Error).message}`;
      }
    }

    return NextResponse.json(
      { success: false, error: 'ESTIMATE_FAILED', message: lastError || 'Failed to estimate food macros with AI.' },
      { status: 502 }
    );
  } catch (err) {
    return NextResponse.json(
      { success: false, error: 'SERVER_ERROR', message: (err as Error).message },
      { status: 500 }
    );
  }
}
