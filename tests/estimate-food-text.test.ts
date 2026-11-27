import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { POST } from '../src/app/api/estimate-food-text/route';
import { NextRequest } from 'next/server';

describe('AI Text Food Macro Estimator API Tests', () => {
  test('returns 400 when no food items are provided', async () => {
    const req = new NextRequest('http://localhost:3000/api/estimate-food-text', {
      method: 'POST',
      body: JSON.stringify({ items: '   ' }),
    });

    const res = await POST(req);
    assert.equal(res.status, 400);

    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.error, 'NO_ITEMS');
  });

  test('returns demo estimate when isDemo=true', async () => {
    const req = new NextRequest('http://localhost:3000/api/estimate-food-text', {
      method: 'POST',
      body: JSON.stringify({
        items: '6 Chapathi, 200g semiya / upma',
        isDemo: true,
      }),
    });

    const res = await POST(req);
    assert.equal(res.status, 200);

    const json = await res.json();
    assert.equal(json.success, true);
    assert.equal(json.data.carb_size, 'large');
    assert.ok(json.data.carbs_g >= 150);
    assert.ok(json.data.protein_g >= 25);
    assert.ok(json.data.fiber_g >= 15);
    assert.ok(json.data.sugar_g >= 5);
    assert.ok(json.data.calories >= 850);
    assert.ok(Array.isArray(json.data.breakdown));
    assert.equal(json.data.breakdown.length, 2);
    assert.equal(json.data.breakdown[0].item, '6 Chapathi');
  });

  test('returns 401 when no API key is available and isDemo=false', async () => {
    // Stash environment keys temporarily
    const prevGroq = process.env.GROQ_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevGoogle = process.env.GOOGLE_API_KEY;
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevOpenRouter = process.env.OPENROUTER_API_KEY;
    delete process.env.GROQ_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.OPENROUTER_API_KEY;

    const req = new NextRequest('http://localhost:3000/api/estimate-food-text', {
      method: 'POST',
      body: JSON.stringify({
        items: '2 dosas with chutney',
        isDemo: false,
      }),
    });

    const res = await POST(req);
    assert.equal(res.status, 401);

    const json = await res.json();
    assert.equal(json.success, false);
    assert.equal(json.error, 'NO_API_KEY');

    // Restore
    if (prevGroq) process.env.GROQ_API_KEY = prevGroq;
    if (prevGemini) process.env.GEMINI_API_KEY = prevGemini;
    if (prevOpenAi) process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevGoogle) process.env.GOOGLE_API_KEY = prevGoogle;
    if (prevAnthropic) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    if (prevOpenRouter) process.env.OPENROUTER_API_KEY = prevOpenRouter;
  });
});
