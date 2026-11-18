// Entry point del island de la landing
// Spec: PROJECT.md §21.9 — degradación graciosa si React no monta
import { StrictMode, lazy, Suspense, useEffect, useState, useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import '../styles/tokens.css'
import '../styles/islands.css'
import '../styles/belt.css'

const ShaderBackground = lazy(() => import('./ShaderBackground').then(m => ({ default: m.ShaderBackground })))
const ScrollReveal = lazy(() => import('./ScrollReveal').then(m => ({ default: m.ScrollReveal })))

// ClientOnly: solo renderiza hijos después de la hidratación (evita useLayoutEffect #321 en SSR)
function ClientOnly({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])
  // useSyncExternalStore para evitar flash en hidratación concurrente
  const isMounted = useSyncExternalStore(
    (cb) => { window.addEventListener('load', cb); return () => window.removeEventListener('load', cb); },
    () => mounted,
    () => false
  )
  if (!isMounted) return null
  return <>{children}</>
}

// DishOrbitCarousel: solo se importa en cliente (evita useLayoutEffect #321 en SSR)
const DishOrbitCarousel = lazy(() => 
  typeof window !== 'undefined' 
    ? import('./DishOrbitCarousel').then(m => ({ default: m.DishOrbitCarousel }))
    : Promise.resolve({ default: () => null })
)
import type { Dish } from './DishOrbitCarousel'

interface HeroBgProps {
  colorA?: string;
  colorB?: string;
  colorC?: string;
  intensity?: number;
  toneShift?: number;
}

function IslandBg(props: HeroBgProps) {
  return (
    <StrictMode>
      <Suspense fallback={null}>
        <ShaderBackground {...props} />
      </Suspense>
    </StrictMode>
  );
}

// ============================================================
// DishOrbitCarousel — los platos son las filas REALES de la tabla flavors.
//
// Antes este archivo traia 5 platos de demo fijos (con fotos data-URL WebP
// truncadas: el navegador las rechazaba con ERR_INVALID_URL y el E2E de la
// landing caia por "errores de consola"). Ademas los platos de demo no
// tenian id, asi que "Order food" abria el modal con undefined.
//
// Ahora el carrusel consume el catalogo que publica el script de la landing
// (window.__mymochisCatalog), igual que hacia la cinta MochiBelt antes: sin
// una segunda peticion a /api/public. Los datos de demo quedan como
// respaldo si el catalogo todavia no llego.
// ============================================================
const FALLBACK_PHOTO = 'img/instagram/mochi-08.jpg';

interface CatalogFlavor {
  id: string;
  name: string;
  description?: string;
  price?: number;
  image_url?: string;
  category_name?: string;
  config?: {
    photo?: string;
    accent?: string;
    ribbon?: string | null;
    description_short?: string;
    category?: string;
  };
}

// Fotos de respaldo por sabor canonico (las mismas del catalogo de
// public/img/mochis/mochis.config.json). Se usan si el admin no subio una foto.
const FALLBACK_PHOTOS: Record<string, string> = {
  'clasico-fresa': 'img/instagram/mochi-11.jpg',
  'clasico-chokis': 'img/instagram/mochi-10.jpg',
  'blueberry-cheesecake': 'img/instagram/mochi-12.jpg',
  'durazno-caramelizado': 'img/instagram/mochi-13.jpg',
  'crema-pastelera': 'img/instagram/mochi-09.jpg',
};

// Fondo del carrusel: la foto de la cocina que ya usa la landing.
const IMG_ROOM = "img/instagram/mochi-06.jpg";

// Plantilla de un plato del carrusel a partir de una fila del catalogo.
function dishFromFlavor(f: CatalogFlavor): Dish {
  const accent = f.config?.accent || '#E94560';
  const photo = f.image_url || f.config?.photo || FALLBACK_PHOTOS[f.id] || FALLBACK_PHOTO;
  const nombre = f.name || 'Mochi';
  // El carrusel parte el nombre en dos pesos: la primera palabra y el resto.
  const [primera, ...resto] = nombre.split(' ');
  return {
    id: f.id,
    title: primera,
    subtitle: resto.join(' ') || 'artesanal',
    label: `${nombre} · $${Number(f.price || 0).toLocaleString('es-CO')}`,
    image: photo,
    alt: f.config?.description_short || f.description || nombre,
    eyebrow: f.config?.ribbon ? f.config.ribbon : undefined,
    rating: 5,
    chef: 'Cocina MyMochis',
    kitchen: 'Cocina oculta, Neiva',
    description: f.config?.description_short || f.description || '',
    likes: 0,
    accent,
  };
}

function CarouselIsland({ autoplay }: { autoplay?: boolean }) {
  const [entries, setEntries] = useState<CatalogFlavor[]>([]);
  const openOrderModal = (window as unknown as { openOrderModal?: (id: string) => void }).openOrderModal;

  useEffect(() => {
    const apply = () => {
      const raw = (window as unknown as { __mymochisCatalog?: { flavors?: CatalogFlavor[] } }).__mymochisCatalog;
      if (raw && raw.flavors) setEntries(raw.flavors);
    };
    apply();
    window.addEventListener('mymochis:catalog', apply);
    // Respaldo: si el evento llego antes del montaje, el reintento lo pilla.
    // Aumentado a 15s para dar tiempo a que la API cargue el catálogo.
    const retry = window.setTimeout(apply, 15000);
    return () => {
      window.removeEventListener('mymochis:catalog', apply);
      window.clearTimeout(retry);
    };
  }, []);

  const dishes: Dish[] = entries.map(dishFromFlavor);

  return (
    <DishOrbitCarousel
      dishes={dishes}
      backdrop={IMG_ROOM}
      loop={true}
      height="70svh"
      onOrder={(dish) => {
        if (dish.id && typeof openOrderModal === 'function') openOrderModal(dish.id);
      }}
      onChange={(index) => {
        console.log('Changed to dish', index);
      }}
    />
  );
}

if (typeof document !== 'undefined') {
  // Variante solo-fondo: el shader Silk (liquido, interactivo, con oscilacion
  // de tonos) como ambiente de TODA la pagina, detras del contenido
  // (position: fixed via .page-shader en islands.css).
  document.querySelectorAll<HTMLElement>('[data-island="hero-bg"]').forEach((el) => {
    try {
      const props: HeroBgProps = JSON.parse(el.dataset.props || '{}');
      createRoot(el).render(<IslandBg {...props} />);
    } catch (e) {
      console.warn('[mymochis/hero-bg] mount failed', e);
    }
  });

  // DishOrbitCarousel (2026-11-11): reemplaza a MochiBelt — rueda orbital con plato, título, chef card y banda pastel.
  document.querySelectorAll<HTMLElement>('[data-island="belt"]').forEach((el) => {
    try {
      const props = JSON.parse(el.dataset.props || '{}');
      createRoot(el).render(
        <StrictMode>
          <Suspense fallback={null}>
            <ClientOnly>
              <CarouselIsland autoplay={props.autoplay !== false} />
            </ClientOnly>
          </Suspense>
        </StrictMode>,
      );
    } catch (e) {
      console.warn('[mymochis/carousel] mount failed', e);
    }
  });

  // ScrollReveal (21st.dev style): anima el DOM existente al hacer scroll.
  // Siempre activo en la landing — sin él la página es la misma, solo menos
  // movimiento.
  const revealHost = document.createElement('div');
  document.body.appendChild(revealHost);
  createRoot(revealHost).render(
    <StrictMode>
      <Suspense fallback={null}>
        <ScrollReveal />
      </Suspense>
    </StrictMode>
  );
}