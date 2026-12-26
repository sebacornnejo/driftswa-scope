import { describe, expect, it } from 'vitest';
import {
  bearing, compass, coord, depth, distance, duration, speed, speedFromMs, speedToMs,
} from '../src/nav/units';

describe('distancia', () => {
  it('nudos náuticos con coma decimal en español y unidad mn', () => {
    expect(distance(1852, 'nm', 'es')).toEqual({ value: '1,0', unit: 'mn' });
    expect(distance(9260, 'nm', 'es')).toEqual({ value: '5,0', unit: 'mn' });
    expect(distance(250000, 'nm', 'es')).toEqual({ value: '135', unit: 'mn' });
  });

  it('nm, km y mi en inglés con punto decimal', () => {
    expect(distance(1852, 'nm', 'en')).toEqual({ value: '1.0', unit: 'nm' });
    expect(distance(12345, 'km', 'en')).toEqual({ value: '12', unit: 'km' });
    expect(distance(1609.344, 'mi', 'en')).toEqual({ value: '1.0', unit: 'mi' });
  });
});

describe('velocidad', () => {
  it('convierte desde m/s y usa el nombre de la unidad en cada idioma', () => {
    expect(speed(1852 / 3600, 'kn', 'es')).toEqual({ value: '1,0', unit: 'nudos' });
    expect(speed((1852 / 3600) * 2.5, 'kn', 'en')).toEqual({ value: '2.5', unit: 'kn' });
    expect(speed(10, 'kmh', 'es')).toEqual({ value: '36,0', unit: 'km/h' });
    expect(speed(3.5, 'ms', 'en')).toEqual({ value: '3.50', unit: 'm/s' });
  });

  it('ida y vuelta con nudos y km/h', () => {
    expect(speedToMs(10, 'kn')).toBeCloseTo(5.144444, 5);
    expect(speedToMs(36, 'kmh')).toBeCloseTo(10, 10);
    expect(speedFromMs(10, 'kmh')).toBeCloseTo(36, 10);
    expect(speedFromMs(speedToMs(7, 'kn'), 'kn')).toBeCloseTo(7, 10);
  });
});

describe('profundidad', () => {
  it('brazas de 1,8288 m', () => {
    expect(depth(100, 'fm', 'es')).toEqual({ value: '54,7', unit: 'brazas' });
    expect(depth(100, 'fm', 'en')).toEqual({ value: '54.7', unit: 'fathoms' });
    expect(depth(10, 'fm', 'en')).toEqual({ value: '5.5', unit: 'fathoms' });
  });

  it('pies y metros, agrupando miles según el idioma', () => {
    expect(depth(100, 'ft', 'en')).toEqual({ value: '328', unit: 'ft' });
    expect(depth(1000, 'm', 'es')).toEqual({ value: '1.000', unit: 'm' });
    expect(depth(1000, 'm', 'en')).toEqual({ value: '1,000', unit: 'm' });
  });
});

describe('duración', () => {
  it('omite las partes en cero y no muestra segundos', () => {
    expect(duration(45 * 60, 'es')).toBe('45 min');
    expect(duration(7 * 3600 + 20 * 60, 'es')).toBe('7 h 20 min');
    expect(duration(3600, 'en')).toBe('1 h');
    expect(duration(86400, 'es')).toBe('1 d');
    expect(duration(2 * 86400 + 5 * 3600, 'en')).toBe('2 d 5 h');
  });
});

describe('rumbo y rosa', () => {
  it('siempre tres cifras y 360 pasa a 000', () => {
    expect(bearing(47.4)).toBe('047°');
    expect(bearing(5)).toBe('005°');
    expect(bearing(359.6)).toBe('000°');
    expect(bearing(360)).toBe('000°');
    expect(bearing(-10)).toBe('350°');
  });

  it('dieciséis rumbos; el español usa O para oeste', () => {
    expect(compass(0, 'en')).toBe('N');
    expect(compass(22.5, 'en')).toBe('NNE');
    expect(compass(90, 'es')).toBe('E');
    expect(compass(225, 'es')).toBe('SO');
    expect(compass(225, 'en')).toBe('SW');
    expect(compass(270, 'es')).toBe('O');
    expect(compass(270, 'en')).toBe('W');
    expect(compass(315, 'es')).toBe('NO');
    expect(compass(340, 'es')).toBe('NNO');
    expect(compass(348.7, 'en')).toBe('NNW');
  });
});

describe('coordenadas', () => {
  it('grados y minutos decimales, como en la carta', () => {
    expect(coord([-58.02, -45.2], 'dmm', 'es')).toEqual({ lat: '45°12,000′ S', lon: '58°01,200′ O' });
    expect(coord([-58.02, -45.2], 'dmm', 'en')).toEqual({ lat: '45°12.000′ S', lon: '58°01.200′ W' });
  });

  it('el redondeo de minutos pasa de grado y nunca muestra 60.000′', () => {
    expect(coord([0, -45.9999999], 'dmm', 'en').lat).toBe('46°00.000′ S');
    expect(coord([0, 0], 'dmm', 'en')).toEqual({ lat: '0°00.000′ N', lon: '0°00.000′ E' });
  });

  it('grados, minutos y segundos; y grados decimales', () => {
    expect(coord([-58.02, -45.2], 'dms', 'en')).toEqual({ lat: '45°12′00.0″ S', lon: '58°01′12.0″ W' });
    expect(coord([-58.02, -45.2], 'dd', 'en')).toEqual({ lat: '45.20000° S', lon: '58.02000° W' });
    expect(coord([-58.02, -45.2], 'dd', 'es')).toEqual({ lat: '45,20000° S', lon: '58,02000° O' });
  });

  it('el meridiano de 180 es este', () => {
    expect(coord([180, 0], 'dd', 'en').lon).toBe('180.00000° E');
  });
});

describe('posición aproximada', () => {
  it('sin decimales de minuto', () => {
    expect(coord([-60.2567, -45.5081], 'dmm', 'es', true)).toEqual({ lat: '45°30′ S', lon: '60°15′ O' });
    expect(coord([-60.2567, -45.5081], 'dd', 'en', true)).toEqual({ lat: '45.51° S', lon: '60.26° W' });
  });
});
