"""Corre lotes con Parcels: python motor_parcels.py campo.nc lote.npz salida.npz [campo lote salida …]"""
import logging, sys, warnings
import numpy as np, xarray as xr
logging.disable(logging.CRITICAL); warnings.filterwarnings('ignore')
import parcels
from parcels.convert import copernicusmarine_to_sgrid
from fisica import DT, Lote, morir_con_padre

_c = {}
def campos(f):
    if f not in _c:
        _c.clear(); d = xr.open_dataset(f).load().expand_dims(depth=[0.], axis=1); d.depth.attrs = dict(positive='down', units='m', standard_name='depth', axis='Z')
        _c[f] = parcels.FieldSet.from_sgrid_conventions(copernicusmarine_to_sgrid(fields=dict(U=d.uo, V=d.vo)))
    return _c[f]

def correr(campo, lote, salida):
    L = Lote(lote); n = L.lon.size; vivo = L.por == 0; paso = dict(k=0)
    if vivo.any():
        def Empujar(particles, fieldset):
            ids = np.asarray(particles.particle_id, int)-base; k = paso['k']; x, y = np.asarray(particles.x, 'f8'), np.asarray(particles.y, 'f8')
            ex, ey = L.empuje(k, ids, y); m = vivo[ids]; dx, dy = np.where(m, np.asarray(particles.dx, 'f8')+ex, 0), np.where(m, np.asarray(particles.dy, 'f8')+ey, 0)
            q = L.anotar(k, ids[m], (x+dx)[m], (y+dy)[m]); vivo[ids[m][q]] = False; particles.dx = dx; particles.dy = dy; paso['k'] += 1
        P = parcels.ParticleSet(campos(campo), pclass=parcels.Particle, x=L.lon, y=L.lat, z=np.zeros(n), t=np.repeat(np.datetime64(L.t0, 's').astype('datetime64[ns]'), n)); base = int(np.asarray(P.particle_id).min())
        P.execute([parcels.kernels.AdvectionRK4, Empujar], runtime=np.timedelta64(L.pasos*DT, 's'), dt=np.timedelta64(L.sentido*DT, 's'), verbose_progress=False)
        if paso['k'] != L.pasos: raise RuntimeError(f"Parcels dio {paso['k']} pasos en vez de {L.pasos}")
    L.guardar(salida)

if __name__ == '__main__':
    morir_con_padre()
    a = sys.argv[1:]
    for i in range(0, len(a), 3): correr(*a[i:i+3]); print('listo', a[i+2], parcels.__version__, flush=True)
