"""Lo que los dos motores comparten, para que la única diferencia entre ellos sea cómo interpolan e integran."""
import ctypes, signal
import numpy as np
M = np.pi/180*6371000.                   # metros por grado
DT = 1800                                # segundos

def morir_con_padre():
    """Si el proceso que nos lanzó muere de golpe, este también: no quedan cálculos huérfanos (Linux)."""
    ctypes.CDLL(None).prctl(1, signal.SIGKILL)

class Lote:
    """Un grupo de derivadores: salidas, perturbaciones ya sorteadas y mapa de detención. Se lee de un .npz."""
    def __init__(s, f):
        with np.load(f) as d: s.lon, s.lat, s.du, s.dv, s.alto, s.ax, s.ay, s.paso = (d[k] for k in ('lon', 'lat', 'du', 'dv', 'alto', 'ax', 'ay', 'paso'))
        s.t0, s.sentido, s.pasos, s.cada = (int(x) for x in s.paso); n = s.lon.size
        s.nt = s.pasos//s.cada+1; s.X, s.Y = (np.repeat(a[:, None], s.nt, 1).astype('f8') for a in (s.lon, s.lat))
        s.fin = np.full(n, s.nt-1); s.por = s.parada(s.lon, s.lat); s.fin[s.por > 0] = 0
    def parada(s, x, y):
        i = np.rint((np.asarray(x, 'f8')-s.ax[0])/(s.ax[1]-s.ax[0])); j = np.rint((np.asarray(y, 'f8')-s.ay[0])/(s.ay[1]-s.ay[0]))
        bien = (i >= 0) & (j >= 0) & (i < s.ax.size) & (j < s.ay.size) & np.isfinite(i+j); r = np.full(i.shape, 2, 'u1')
        r[bien] = s.alto[j[bien].astype(int), i[bien].astype(int)]; return r
    def empuje(s, k, ids, y):
        """Desplazamiento en grados por la turbulencia y el error de la corriente durante el paso k."""
        return s.du[k, ids]/(M*np.cos(np.radians(y))), s.dv[k, ids]/M
    def anotar(s, k, ids, x, y):
        """Posiciones después del paso k. Devuelve cuáles se detienen."""
        r = s.parada(x, y); q = r > 0; s.por[ids[q]] = r[q]; j = -(-(k+1)//s.cada); s.fin[ids[q]] = j
        for a, z in ((s.X, x), (s.Y, y)):
            z = np.asarray(z, 'f8')
            if (k+1) % s.cada == 0: a[ids, j] = z
            a[ids[q], j] = z[q]
        return q
    def guardar(s, f):
        for i in np.flatnonzero(s.fin < s.nt-1): s.X[i, s.fin[i]:] = s.X[i, s.fin[i]]; s.Y[i, s.fin[i]:] = s.Y[i, s.fin[i]]
        np.savez(f, lon=s.X, lat=s.Y, fin=s.fin, por=s.por)

def sortear(rng, n, pasos, K, sigma, dias, libres):
    """Metros por paso para cada derivador: paseo al azar (K) más una velocidad de error que se renueva en `dias` días.
    `libres`: 0 para el que sale exactamente del punto, que no lleva perturbación."""
    a = np.exp(-DT/(dias*86400)); sal = []
    for _ in range(2):
        r = rng.standard_normal((pasos, n)); e = np.empty((pasos, n)); e[0] = r[0]
        for k in range(1, pasos): e[k] = a*e[k-1]+np.sqrt(1-a*a)*r[k]
        sal.append((e*sigma*DT+rng.standard_normal((pasos, n))*np.sqrt(2*K*DT))*libres)
    return sal
