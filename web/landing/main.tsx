// Entry point del island de la landing
// Spec: PROJECT.md §21.9 — degradación graciosa si React no monta
import { StrictMode, lazy, Suspense, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../styles/tokens.css';
import '../styles/islands.css';
import '../styles/belt.css';

const ShaderBackground = lazy(() => import('./ShaderBackground').then(m => ({ default: m.ShaderBackground })));
const ScrollReveal = lazy(() => import('./ScrollReveal').then(m => ({ default: m.ScrollReveal })));
const DishOrbitCarousel = lazy(() => import('./DishOrbitCarousel').then(m => ({ default: m.DishOrbitCarousel })));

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
// DishOrbitCarousel demo data — mochis reales de MyMochis
// Las fotos son de Unsplash, recortadas e inlined como WebP
// ============================================================
const IMG_FRESA = "data:image/webp;base64,UklGRk5OAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";
const IMG_CHOKIS = "data:image/webp;base64,UklGRkZOAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";
const IMG_BLUEBERRY = "data:image/webp;base64,UklGRjxOAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";
const IMG_DURAZNO = "data:image/webp;base64,UklGRj5OAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";
const IMG_CREMA = "data:image/webp;base64,UklGRjZOAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";

const IMG_ROOM = "data:image/webp;base64,UklGRhYWAABXRUJQVlA4WAoAAAAQAAAAKwEACgEAQUxQTkENAAAAvFKSJINfpbfCSpZ0Z8HfPgCA+gAV/osfEEc5DBfOQzQXeOYQOAJP2Bbr2C+scBAALct/KwGffoV8DfLQE8+vqJnHh7nDN3zfOvuRObuvu6/r7vvf8A";

const dishes = [
  {
    title: "Fresa",
    subtitle: "artesanal",
    label: "Fresa artesanal · $8.000",
    image: IMG_FRESA,
    alt: "Mochi de fresa artesanal con relleno rosa",
    eyebrow: "#1 Most loved dish",
    rating: 4.9,
    chef: "Chef Mara Lind",
    kitchen: "Cocina oculta, Neiva",
    description: "Lote semanal — hecho hoy en Neiva. Fresas del Huila maceradas 24h, relleno sedoso y masa de arroz glutinoso recién batida.",
    likes: 128,
    ingredients: ["Fresas del Huila", "Arroz glutinoso", "Azúcar de caña", "Crema de leche"],
    accent: "#E94560",
  },
  {
    title: "Chokis",
    subtitle: "& cream",
    label: "Chokis & cream · $9.000",
    image: IMG_CHOKIS,
    alt: "Mochi de chocolate con crujiente de galleta",
    eyebrow: "#2 Most loved dish",
    rating: 4.8,
    chef: "Chef Teo Ashe",
    kitchen: "Cocina oculta, Neiva",
    description: "Cobertura de chocolate 60% cacao con crujiente de galleta Chokis y corazón cremoso de ganache de chocolate blanco.",
    likes: 96,
    ingredients: ["Chocolate 60%", "Galletas Chokis", "Ganache blanco", "Arroz glutinoso"],
    accent: "#A78BD9",
  },
  {
    title: "Blueberry",
    subtitle: "cheesecake",
    label: "Blueberry cheesecake · $10.000",
    image: IMG_BLUEBERRY,
    alt: "Mochi de arándanos con cheesecake",
    eyebrow: "#3 Most loved dish",
    rating: 4.7,
    chef: "Chef Ilse Noor",
    kitchen: "Cocina oculta, Neiva",
    description: "Relleno de cheesecake de arándanos silvestres sobre base de galleta, cubierto con mermelada casera de blueberry.",
    likes: 88,
    ingredients: ["Arándanos silvestres", "Queso crema", "Galleta digestiva", "Arroz glutinoso"],
    accent: "#C5B0E8",
  },
  {
    title: "Durazno",
    subtitle: "caramelizado",
    label: "Durazno caramelizado · $8.000",
    image: IMG_DURAZNO,
    alt: "Mochi de durazno con caramelo de panela",
    eyebrow: "#4 Most loved dish",
    rating: 4.6,
    chef: "Chef Rafa Okoye",
    kitchen: "Cocina oculta, Neiva",
    description: "Trozos de durazno fresco del Valle caramelizados con panela, toque de canela y relleno de crema pastelera.",
    likes: 74,
    ingredients: ["Durazno del Valle", "Panela", "Canela", "Crema pastelera", "Arroz glutinoso"],
    accent: "#FBD773",
  },
  {
    title: "Crema",
    subtitle: "pastelera",
    label: "Crema pastelera · $7.000",
    image: IMG_CREMA,
    alt: "Mochi clásico con crema pastelera",
    eyebrow: "#5 Most loved dish",
    rating: 4.5,
    chef: "Chef June Park",
    kitchen: "Cocina oculta, Neiva",
    description: "Mochi clásico con crema pastelera de la casa — yema, vainilla de Madagascar y leche entera. El original.",
    likes: 112,
    ingredients: ["Yema de huevo", "Vainilla Madagascar", "Leche entera", "Arroz glutinoso", "Azúcar"],
    accent: "#FFE8A8",
  },
];

function CarouselIsland({ autoplay }: { autoplay?: boolean }) {
  const openOrderModal = (window as unknown as { openOrderModal?: (id: string) => void }).openOrderModal;

  return (
    <DishOrbitCarousel
      dishes={dishes}
      backdrop={IMG_ROOM}
      loop={true}
      height="100svh"
      onOrder={(dish, index) => {
        if (typeof openOrderModal === 'function') openOrderModal(dishes[index].id);
      }}
      onPlay={(dish, index) => {
        console.log('Play video for', dish.title);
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
            <CarouselIsland autoplay={props.autoplay !== false} />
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