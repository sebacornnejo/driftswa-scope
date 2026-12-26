import type { Text } from '../contract';

/**
 * Escalas para trayectorias sobre fondo oscuro, del mínimo al máximo. Ninguna empieza en un color
 * casi negro: la línea se perdería en el mapa. viridis, cividis y plasma: matplotlib (CC0);
 * thermal y haline: cmocean (Thyng et al. 2016, MIT). La primera es propia.
 */
export const palettes = {
  scope: {
    name: { es: 'Scope', en: 'Scope' },
    colors: ['#7040ff', '#4a5cff', '#2388f0', '#17b4c8', '#2fd38c', '#7deb3d', '#b9ff1a', '#f1ff9a'],
  },
  viridis: {
    name: { es: 'Viridis, apta para daltonismo', en: 'Viridis, colour-blind safe' },
    colors: ['#3b528b', '#31688e', '#287c8e', '#21918c', '#20a486', '#35b779', '#5ec962', '#90d743', '#c8e020', '#fde725'],
  },
  cividis: {
    name: { es: 'Cividis, apta para daltonismo', en: 'Cividis, colour-blind safe' },
    colors: ['#4a536c', '#5f636f', '#737475', '#888578', '#9e9676', '#b6a96f', '#cebc63', '#e7d150', '#fee838'],
  },
  plasma: {
    name: { es: 'Plasma', en: 'Plasma' },
    colors: ['#8f2fc4', '#ae2892', '#c6417d', '#da5b69', '#eb7556', '#f79143', '#fdb130', '#fbd324', '#f0f921'],
  },
  thermal: {
    name: { es: 'Térmica', en: 'Thermal' },
    colors: ['#7d5aa8', '#a25b87', '#be637b', '#db6e68', '#f1804f', '#fb993f', '#fbb93e', '#f4da4a', '#e8fa5b'],
  },
  haline: {
    name: { es: 'Halina', en: 'Haline' },
    colors: ['#1a688c', '#2a7989', '#378a88', '#419b86', '#4dae7f', '#62bf73', '#82ce63', '#b1d95d', '#dce377', '#fdef9a'],
  },
} as const satisfies Record<string, { name: Text; colors: readonly string[] }>;

export type PaletteId = keyof typeof palettes;

/** Colores de identidad: los vecinos se distinguen también con daltonismo. El rótulo siempre acompaña. */
export const hues = ['#a8ff00', '#ff5fa8', '#2fa8ff', '#ff8a1f', '#a98bff', '#00c9a0', '#ff4b4b', '#f4f4f4'] as const;
