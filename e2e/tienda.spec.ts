// E2E del MERCADO (2026-11-17) — ahora vive en la landing.
//
// Lo que se verifica:
//  1. el marketplace carga el catálogo y permite agregar al carrito;
//  2. no hay overflow horizontal;
//  3. los controles interactivos cumplen el mínimo AA de 24px;
//  4. los botones +/- del carrito son de 44px (uso sin apuntar);
//  5. la aurora (WebGL) se monta y el fondo deja ver el shader.
import { test, expect } from '@playwright/test';

test.describe('mercado', () => {
  test('carga el catalogo y agrega un producto al carrito', async ({ page }) => {
    const errores: string[] = [];
    page.on('pageerror', (e) => errores.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errores.push(m.text()); });

    await page.goto('/');
    await page.waitForTimeout(1200);

    // Scroll al marketplace
    await page.locator('#marketplace').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);

    const productos = page.locator('.mkt-card');
    await expect(productos.first()).toBeVisible({ timeout: 8000 });
    expect(await productos.count()).toBeGreaterThan(0);

    // El primer producto debe poder agregarse al carrito.
    const addBtn = productos.first().locator('[data-mkt-act="inc"]').first();
    if (await addBtn.count()) {
      await addBtn.click();
      await page.waitForTimeout(600);
    }

    // La barra del carrito debe aparecer
    const cartBar = page.locator('#mkt-cart-bar');
    await expect(cartBar).toBeVisible({ timeout: 5000 });

    expect(errores, `errores de consola: ${errores.join(' | ')}`).toEqual([]);
  });

  test('no hay overflow horizontal en el marketplace', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(1000);
    await page.locator('#marketplace').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);

    const m = await page.evaluate(() => {
      const de = document.documentElement;
      return {
        scrollW: de.scrollWidth,
        innerW: window.innerWidth,
        bodyScrollW: document.body.scrollWidth,
      };
    });
    expect(
      m.scrollW,
      `scrollWidth ${m.scrollW} > innerWidth ${m.innerW} (body ${m.bodyScrollW})`,
    ).toBeLessThanOrEqual(m.innerW + 1);
  });

  test('todo control interactivo cumple el minimo AA de 24px', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(1000);
    await page.locator('#marketplace').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);

    const chicos = await page.evaluate(() => {
      const out: string[] = [];
      for (const el of document.querySelectorAll('button, a[href]')) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;   // oculto: no cuenta
        if (getComputedStyle(el).visibility === 'hidden') continue;
        if (r.height < 24 || r.width < 24) {
          out.push(`${el.tagName}.${String(el.className).slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
      }
      return out.slice(0, 12);
    });
    expect(chicos, `targets bajo 24px (WCAG 2.2 AA): ${chicos.join(' | ')}`).toEqual([]);
  });

  test('los botones +/- del carrito son de 44px (uso sin apuntar)', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(1200);
    await page.locator('#marketplace').scrollIntoViewIfNeeded();
    await page.waitForTimeout(800);

    // Agregar un producto para que aparezca el carrito
    const addBtn = page.locator('.mkt-card [data-mkt-act="inc"]').first();
    await addBtn.click();
    await page.waitForTimeout(800);

    const botones = page.locator('.mkt-qty button');
    const n = await botones.count();
    expect(n, 'no hay controles de cantidad en el carrito').toBeGreaterThan(0);

    for (let i = 0; i < Math.min(n, 4); i++) {
      const box = await botones.nth(i).boundingBox();
      expect(box?.width ?? 0, `boton ${i} ancho`).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0, `boton ${i} alto`).toBeGreaterThanOrEqual(44);
    }
  });

  test('la aurora se monta y el fondo deja ver el shader', async ({ page }) => {
    await page.goto('/');
    await page.waitForTimeout(2500);

    const info = await page.evaluate(() => {
      const shader = document.querySelector('.page-shader');
      const canvas = shader?.querySelector('canvas');
      const card = document.querySelector('.mkt-card');
      return {
        hayShader: !!shader,
        hayCanvas: !!canvas,
        bodyBg: getComputedStyle(document.body).backgroundColor,
        cardFilter: card ? getComputedStyle(card).backdropFilter : '',
      };
    });

    expect(info.hayShader, 'falta el nodo .page-shader').toBe(true);
    expect(info.hayCanvas, 'el bundle no montó la aurora').toBe(true);
    expect(info.bodyBg, 'el body es opaco: la aurora no se vera').toMatch(/0\.\d+|0\s*\)/);
    expect(info.cardFilter, 'las tarjetas no dejan ver el shader').toContain('blur');
  });
});
