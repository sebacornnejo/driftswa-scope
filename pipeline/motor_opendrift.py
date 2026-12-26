"""Corre lotes con OpenDrift: python motor_opendrift.py campo.nc lote.npz salida.npz [campo lote salida …]"""
import sys, datetime as D
import numpy as np, opendrift
from opendrift.models.oceandrift import OceanDrift
from opendrift.readers.reader_netCDF_CF_generic import Reader
from fisica import DT, Lote, morir_con_padre

NADA = ('x_wind', 'y_wind', 'land_binary_mask', 'horizontal_diffusivity', 'ocean_vertical_diffusivity', 'upward_sea_water_velocity', 'sea_surface_wave_stokes_drift_x_velocity', 'sea_surface_wave_stokes_drift_y_velocity')
AJUSTES = {**{f'environment:constant:{n}': 0 for n in NADA}, 'general:use_auto_landmask': False, 'general:coastline_action': 'none', 'seed:ocean_only': False, 'drift:advection_scheme': 'runge-kutta4', 'drift:max_speed': 3.,
           'drift:stokes_drift': False, 'drift:vertical_mixing': False, 'drift:vertical_advection': False}

class Deriva(OceanDrift):
    """OceanDrift en 2D con RK4. El oleaje ya viene sumado en el campo de cada boya; la costa y el azar son los de `fisica`."""
    def update(self):
        self.advect_ocean_current(); L, e = self.lote, self.elements; ids = np.asarray(e.origin_marker, int); dx, dy = L.empuje(L.k, ids, np.asarray(e.lat, 'f8')); e.lon = e.lon+dx; e.lat = e.lat+dy
        q = L.anotar(L.k, ids, e.lon, e.lat); L.k += 1
        if q.any(): self.deactivate_elements(q, reason='detenido')

def correr(campo, lote, salida):
    L = Lote(lote); L.k = 0; L.vivos = np.flatnonzero(L.por == 0)
    if L.vivos.size:
        o = Deriva(loglevel=50); o.lote = L; o.add_reader(Reader(campo))
        for k, v in AJUSTES.items(): o.set_config(k, v)
        o.seed_elements(lon=L.lon[L.vivos], lat=L.lat[L.vivos], time=D.datetime(1970, 1, 1)+D.timedelta(seconds=L.t0), z=0, wind_drift_factor=0,
                        origin_marker=L.vivos)      # la numeración propia de OpenDrift se invierte cuando corre hacia atrás
        o.run(steps=L.pasos, time_step=L.sentido*DT, time_step_output=L.sentido*L.cada*DT)
        # OpenDrift no avisa si algo falla a mitad de camino: se comprueba aquí
        if L.k != L.pasos and (L.por == 0).any(): raise RuntimeError(f'OpenDrift dio {L.k} pasos en vez de {L.pasos}: {o.get_messages()}')
    L.guardar(salida)

if __name__ == '__main__':
    morir_con_padre()
    a = sys.argv[1:]
    for i in range(0, len(a), 3): correr(*a[i:i+3]); print('listo', a[i+2], opendrift.__version__, flush=True)
