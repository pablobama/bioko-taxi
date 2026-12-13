// Plano de Malabo, dibujado en SVG con proyección propia.
//
// Las calles vienen de src/mapa-malabo.json, generado por
// scripts/compilar-mapa.mjs a partir de OpenStreetMap. Consecuencias:
//   - Se descarga UNA vez, con la app, y queda cacheado como cualquier otro
//     recurso del paquete.
//   - Funciona sin conexión: no hay ninguna petición de mapa en ejecución.
//   - No hay librería de mapas: el plano son unos cuantos `path` de SVG y la
//     cámara es un `transform`. Mover el mapa cuesta un atributo, no un
//     redibujado, que es lo que lo hace viable en un Android de gama baja.
//
// La cámara encuadra lo que importa en cada momento (ver `Encuadre`): antes de
// pedir, dónde está la persona; con taxi asignado, el coche y su recorrido
// hasta la recogida; ya a bordo, el trayecto hasta el destino.
//
// Licencia: datos de OpenStreetMap (ODbL). La atribución es obligatoria y está
// abajo a la derecha del plano.

import { useEffect, useMemo, useRef, useState } from 'react';
import type { PuntoMapa } from './api';
import { estiloCategoria } from './categorias';
import {
  aPantalla, construirTrazados, crearProyeccion, encuadrar, transformacion,
  TEMA_MAPA, TEMA_MAPA_CLARO, type Camara, type Plano, type Proyeccion, type Punto2D, type Trazados,
} from './proyeccion';
import Cara from './Cara';
import Coche from './Coche';
import { calcularRuta, type Punto } from './rutas';

export interface Marca {
  lat: number;
  lng: number;
  nombre: string;
}

// Qué tiene que caber en pantalla. Lo decide quien usa el mapa, porque depende
// de la fase del viaje y no de la geometría.
export type Encuadre =
  // Dónde está la persona: su barrio. Antes de pedir y mientras busca taxi.
  | 'persona'
  // El coche viniendo a por ella, con el recorrido que le queda.
  | 'recogida'
  // El trayecto del viaje, ya a bordo.
  | 'viaje'
  // Todo lo que anduvo un taxi en un periodo. Solo lo usa el operador.
  | 'recorrido'
  // La flota entera a la vez, para la consola de despacho: lo que importa es
  // ver de un vistazo dónde hay taxis y dónde no hay ninguno.
  | 'flota';

export interface PropiedadesMapa {
  puntos: PuntoMapa[];
  origen?: Marca | null;
  destino?: Marca | null;
  // Etiquetas sobre los extremos, para cuando el operador mira UNA carrera en
  // el despacho (08/10): la hora y el barrio de salida y de llegada, escritos
  // al lado del marcador. En el flujo del pasajero no se pasan —ahí el sitio
  // ya se sabe y el texto encima estorbaría—.
  etiquetasExtremos?: {
    origen?: { titulo: string; sub?: string };
    destino?: { titulo: string; sub?: string };
  } | null;
  // Si `origen` es la posición EN VIVO del pasajero y no el punto donde pidió
  // el taxi (P46-01). Cambia cómo se pinta: un punto que se está moviendo
  // ahora mismo tiene que verse distinto de una chincheta clavada hace diez
  // minutos, o el taxista no sabe a cuál de los dos hacer caso.
  origenEnVivo?: boolean;
  taxi?: { lat: number; lng: number } | null;
  // Señalar un sitio CON EL DEDO. Con `mira`, el plano dibuja una cruz clavada
  // en su centro y avisa por `alMoverCentro` de qué coordenadas hay debajo.
  //
  // Se mueve el PLANO bajo una cruz quieta, y no una chincheta bajo el dedo.
  // En un móvil es la diferencia entre poder y no poder: arrastrando la
  // chincheta, el dedo tapa justo el sitio que se intenta acertar, y además
  // pelea con el gesto de mover el mapa. Así se usa con un pulgar, mirando.
  mira?: boolean;
  alMoverCentro?: (lat: number, lng: number) => void;
  // La flota, para la consola del operador. Es distinto de `taxi`: aquél es EL
  // coche de este viaje, dibujado grande y orientado; éstos son muchos, y lo
  // único que se les pide es decir dónde están y si están libres.
  // Clic en un taxi de la flota: la consola abre su tarjeta. Solo se pasa
  // desde la mesa; en el resto de vistas los puntos no son botones.
  alTocarTaxi?: (id: number) => void;
  // Las esperas (06/10): dónde se está pidiendo taxi AHORA sin tenerlo (rojo,
  // latiendo) y dónde se pidió hace poco y murió sin oferta (apagado). Es el
  // mapa de la demanda que no se sirve, que ninguna tabla enseña.
  esperas?: Array<{
    id: number;
    lat: number;
    lng: number;
    viva: boolean;
    etiqueta?: string;
  }>;
  alTocarEspera?: (id: number, viva: boolean) => void;
  // El suelo del encuadre de flota: los barrios situados de la ciudad. Sin
  // esto, una madrugada sin taxis enseñaba la isla entera —selva y mar— en
  // vez de Malabo, que es donde pasa todo.
  ciudad?: Array<{ lat: number; lng: number }>;
  taxis?: Array<{
    id: number;
    lat: number;
    lng: number;
    matricula: string | null;
    // Número de taxi (el que lleva pintado): es lo que usa la central para
    // nombrarlo. Se enseña al acercar; si no lo tiene, cae a la matrícula.
    numeroTaxi?: string | null;
    libre: boolean;
    // Posición vieja: el taxi sigue en servicio pero hace rato que no manda
    // dónde está. Se pinta hueco para no confundir «ahí está» con «ahí estaba».
    atenuado?: boolean;
  }>;
  buscando?: boolean;
  encuadre?: Encuadre;
  // Paradas del taxi compartido: solo el lugar, nunca de quién es.
  paradas?: Array<{ lat: number; lng: number; esTuya: boolean }>;
  // Por dónde anduvo un taxi (migración 042). Una lista de TRAMOS, no de
  // puntos: entre dos tramos hay un hueco —salió de servicio, se quedó sin
  // cobertura— y unirlos con una recta dibujaría un viaje que no existió.
  //
  // `n` en cada punto es cuántas veces pasó por ahí; con `maxPasadas` se
  // convierte en color, de azul a rojo.
  recorrido?: Array<Array<{ lat: number; lng: number; n?: number }>>;
  maxPasadas?: number;
  // Hacia dónde va el coche, en grados desde el norte y en el sentido de las
  // agujas del reloj (lo que da `coords.heading` del GPS). Con valor, el plano
  // gira para poner eso arriba: lo que el conductor ve por el parabrisas es lo
  // que ve en la parte de arriba de la pantalla, y deja de tener que traducir
  // «a la derecha en el mapa» a «a mi izquierda» a sesenta por hora.
  //
  // null o sin valor: norte arriba, como siempre.
  rumbo?: number | null;
  // Hacia dónde apunta el COCHE, que no siempre es hacia dónde gira el plano.
  //
  // Parado, el plano se queda quieto —mirar un plano que gira en la mano marea
  // y no ayuda— pero el coche sí gira, porque es lo que dice hacia dónde está
  // encarado. En marcha las dos cosas coinciden. Sin valor, se deduce como
  // siempre del siguiente punto de la ruta.
  rumboCoche?: number | null;
  // La ruta que el plano acaba de calcular, para quien la necesite fuera: hoy
  // la guía por voz del taxista. Se pasa desde aquí y no se vuelve a calcular
  // en el panel porque cada cálculo recorre el grafo entero: hacerlo dos veces
  // por cada movimiento del coche sería pagar dos veces lo mismo.
  alCalcularRuta?: (puntos: Array<{ lat: number; lng: number }> | null) => void;
  // Dónde está QUIEN MIRA el mapa. Solo lo usa el pasajero mientras va dentro
  // del taxi: hasta ahora, al subirse, se le quitaba el coche de la pantalla
  // —su posición no es asunto suyo— y con él se iba lo único que se movía. Le
  // quedaba un plano congelado durante todo el trayecto. Esto es lo que sí es
  // suyo: su propia posición, que además ya venía enviando.
  yo?: { lat: number; lng: number } | null;
  // Tocar un punto del recorrido: devuelve la coordenada del trozo tocado, para
  // que quien lo use pregunte por el barrio y la hora de ese paso.
  alTocarRecorrido?: (lat: number, lng: number) => void;
  // Un punto que se mueve a lo largo del recorrido cuando se reproduce.
  animacion?: { lat: number; lng: number } | null;
  // Una «llamada» anclada a un punto del plano: un globo con el barrio y la
  // hora del paso que se ha tocado, con su pico apuntando al sitio exacto.
  nota?: { lat: number; lng: number; titulo: string; sub?: string } | null;
  alCerrarNota?: () => void;
  // Tierra/mar/vías en tonos CLAROS, para la consola de operador (tema centro
  // de mando). El pasajero y el taxista lo dejan en false: mapa oscuro de
  // siempre. Solo cambia el suelo del plano; los marcadores van igual.
  claro?: boolean;
}

// El plano se prepara una sola vez para toda la vida de la aplicación: son
// ~3.700 vías que hay que proyectar y convertir en cadenas de `path`.
type PlanoListo = { plano: Plano; proy: Proyeccion; trazados: Trazados };
let planoCompartido: PlanoListo | null = null;
let cargando: Promise<PlanoListo> | null = null;

function prepararPlano(): Promise<PlanoListo> {
  if (planoCompartido) return Promise.resolve(planoCompartido);
  if (!cargando) {
    cargando = import('./mapa-malabo.json').then((modulo) => {
      const plano = (modulo.default ?? modulo) as unknown as Plano;
      const proy = crearProyeccion(plano.recuadro);
      planoCompartido = { plano, proy, trazados: construirTrazados(plano, proy) };
      return planoCompartido;
    });
  }
  return cargando;
}

// Prioridad del pin cuando dos se pisan: en un plano de ciudad importa más
// saber dónde está el hospital que dónde está el enésimo restaurante.
const PRIORIDAD: Record<string, number> = {
  mercado: 1, hospital: 1, transporte: 1,
  iglesia: 2, farmacia: 2, escuela: 2, gasolinera: 2, plaza: 2, deporte: 2,
  gobierno: 3, hotel: 3, banco: 3,
  restaurante: 4, zona: 5,
};

export default function Mapa({
  puntos, origen, destino, taxi, taxis, alTocarTaxi, esperas, alTocarEspera,
  ciudad, mira = false, alMoverCentro,
  buscando, encuadre = 'persona', paradas, recorrido,
  origenEnVivo = false, etiquetasExtremos = null,
  maxPasadas = 1, rumbo = null, rumboCoche = null, yo = null, alCalcularRuta,
  alTocarRecorrido, animacion = null, nota = null, alCerrarNota, claro = false,
}: PropiedadesMapa) {
  const tema = claro ? TEMA_MAPA_CLARO : TEMA_MAPA;
  const contenedor = useRef<HTMLDivElement>(null);
  const [caja, setCaja] = useState({ ancho: 0, alto: 0 });
  const [listo, setListo] = useState<PlanoListo | null>(planoCompartido);
  const [rutaTaxi, setRutaTaxi] = useState<Punto[] | null>(null);
  const [rutaViaje, setRutaViaje] = useState<Punto[] | null>(null);
  // Girar el plano ayuda conduciendo y estorba mirándolo parado, así que se
  // puede clavar el norte arriba tocando la rosa de los vientos.
  const [norteFijo, setNorteFijo] = useState(false);
  // Encuadre a mano (arrastrar y pellizcar). null = manda el automático.
  //
  // Mientras hay uno, el mapa deja de reencuadrarse solo: si siguiera
  // haciéndolo, cada latido del taxi devolvería la cámara a su sitio y sería
  // imposible mirar dos calles más allá. Se vuelve al automático con el botón,
  // que solo aparece cuando hay algo que deshacer.
  const [camaraManual, setCamaraManual] = useState<Camara | null>(null);
  const [rumboAplicado, setRumboAplicado] = useState<number | null>(null);

  // El rumbo del GPS baila unos grados en cada lectura aunque el coche vaya
  // recto. Aplicarlo tal cual sería un plano temblando sin parar, que además
  // de marear obliga a redibujar 3.700 calles cada vez. Por debajo de este
  // umbral se mantiene el giro que ya había.
  const UMBRAL_GIRO_GRADOS = 8;
  useEffect(() => {
    // Sin rumbo (parado, o el GPS no lo da) se CONSERVA el último: volver al
    // norte de golpe en cada semáforo es peor que quedarse como estaba.
    if (rumbo === null || !Number.isFinite(rumbo)) return;
    setRumboAplicado((previo) => {
      if (previo === null) return rumbo;
      // Diferencia por el lado corto: de 359° a 1° hay 2 grados, no 358.
      const diferencia = Math.abs(((rumbo - previo + 540) % 360) - 180);
      return diferencia < UMBRAL_GIRO_GRADOS ? previo : rumbo;
    });
  }, [rumbo]);

  const rumboMapa = norteFijo || rumboAplicado === null
    ? 0
    : (rumboAplicado * Math.PI) / 180;

  useEffect(() => {
    if (listo) return;
    let vivo = true;
    void prepararPlano().then((p) => { if (vivo) setListo(p); });
    return () => { vivo = false; };
  }, [listo]);

  // Tamaño real del hueco: el SVG se dibuja en píxeles de pantalla, así que la
  // cámara necesita saber cuántos hay.
  useEffect(() => {
    const el = contenedor.current;
    if (!el) return;
    const medir = () => setCaja({ ancho: el.clientWidth, alto: el.clientHeight });
    medir();
    const observador = new ResizeObserver(medir);
    observador.observe(el);
    return () => observador.disconnect();
  }, []);

  // El coche hacia el punto de recogida. Se recalcula solo cuando se ha movido
  // lo bastante: cada lectura de GPS no cambia la ruta, y recalcularla a cada
  // paso gastaría batería sin cambiar nada en pantalla.
  const ultimoCalculoTaxi = useRef<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    if (!taxi || !origen) {
      setRutaTaxi(null);
      ultimoCalculoTaxi.current = null;
      return;
    }
    // ~22 m: suficiente para que la ruta siga al coche calle a calle ahora
    // que el GPS del taxista llega en continuo, sin recalcular con el baile
    // de un GPS parado. El cálculo en sí es barato (milisegundos).
    const previo = ultimoCalculoTaxi.current;
    const movido = previo === null
      || Math.abs(previo.lat - taxi.lat) > 0.0002
      || Math.abs(previo.lng - taxi.lng) > 0.0002;
    if (!movido) return;
    ultimoCalculoTaxi.current = { lat: taxi.lat, lng: taxi.lng };

    let vivo = true;
    void calcularRuta(taxi, origen).then((ruta) => {
      if (!vivo) return;
      setRutaTaxi(ruta ? ruta.puntos : null);
      alCalcularRuta?.(ruta ? ruta.puntos : null);
    });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taxi?.lat, taxi?.lng, origen?.lat, origen?.lng]);

  // El trayecto pedido. Arranca en donde va la persona cuando ya está dentro
  // del coche —lo que le queda por delante, que es lo que quiere ver— y en el
  // punto de recogida mientras todavía espera.
  //
  // Con el mismo freno que la ruta del taxi: se recalcula solo al moverse lo
  // bastante. Sin él, cada lectura del GPS rehace el camino entero sin que
  // cambie un píxel en pantalla.
  const desdeViaje = yo ?? origen ?? null;
  const ultimoCalculoViaje = useRef<{ lat: number; lng: number } | null>(null);
  useEffect(() => {
    if (!desdeViaje || !destino) {
      setRutaViaje(null);
      ultimoCalculoViaje.current = null;
      return;
    }
    const previo = ultimoCalculoViaje.current;
    const movido = previo === null
      || Math.abs(previo.lat - desdeViaje.lat) > 0.0002
      || Math.abs(previo.lng - desdeViaje.lng) > 0.0002;
    if (!movido) return;
    ultimoCalculoViaje.current = { lat: desdeViaje.lat, lng: desdeViaje.lng };

    let vivo = true;
    void calcularRuta(desdeViaje, destino).then((ruta) => {
      if (vivo) setRutaViaje(ruta ? ruta.puntos : null);
    });
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desdeViaje?.lat, desdeViaje?.lng, destino?.lat, destino?.lng]);

  const { ancho, alto } = caja;

  // --- Cámara -------------------------------------------------------------
  const camaraAuto: Camara | null = useMemo(() => {
    if (!listo || ancho === 0 || alto === 0) return null;
    const { aMundo } = listo.proy;
    const enfoque: Punto2D[] = [];

    if (origen) enfoque.push(aMundo(origen.lat, origen.lng));
    // El coche entra en el encuadre siempre que se vea: si está en pantalla,
    // tiene que caber. Es lo que hace que al aceptar la carrera el mapa se
    // abra de golpe para mostrar dónde viene.
    if (taxi) enfoque.push(aMundo(taxi.lat, taxi.lng));

    if (encuadre === 'recogida') {
      // La ruta entera, no solo sus extremos: así no se sale de pantalla la
      // curva que da el coche para llegar.
      for (const p of rutaTaxi ?? []) enfoque.push(aMundo(p.lat, p.lng));
    } else if (encuadre === 'viaje') {
      if (yo) enfoque.push(aMundo(yo.lat, yo.lng));
      if (destino) enfoque.push(aMundo(destino.lat, destino.lng));
      for (const p of rutaViaje ?? []) enfoque.push(aMundo(p.lat, p.lng));
      for (const p of paradas ?? []) enfoque.push(aMundo(p.lat, p.lng));
    } else if (encuadre === 'flota') {
      // Todos, aunque uno se haya ido al otro extremo de la isla: un taxi que
      // no cabe en el encuadre es un taxi que el operador no va a mandar a
      // ningún sitio porque no sabe que existe.
      for (const t of taxis ?? []) enfoque.push(aMundo(t.lat, t.lng));
      for (const e of esperas ?? []) if (e.viva) enfoque.push(aMundo(e.lat, e.lng));
      // EL DISTRITO DE MALABO ENTRA SIEMPRE, y es lo que hace que el mapa
      // arranque centrado en él: su contorno es el suelo del encuadre, así
      // que sin taxis se ve el distrito entero y centrado, y con ellos el
      // que ande por el extremo sur lo amplía sin sacar a Malabo del plano.
      // Es el mismo dato que se dibuja, así que lo que se ve es lo que se
      // encuadra. Cae a `ciudad` (los barrios situados) en ficheros viejos
      // sin límite, y a la isla entera si tampoco hay eso.
      const limite = listo.plano.limite;
      if (limite !== undefined && limite.length >= 6) {
        for (let i = 0; i < limite.length; i += 2) {
          enfoque.push(aMundo(limite[i], limite[i + 1]));
        }
      } else {
        for (const p of ciudad ?? []) enfoque.push(aMundo(p.lat, p.lng));
        if ((taxis ?? []).length === 0 && (ciudad ?? []).length === 0) {
          const { recuadro: caja } = listo.plano;
          enfoque.push(aMundo(caja.sur, caja.oeste));
          enfoque.push(aMundo(caja.norte, caja.este));
        }
      }
    } else if (encuadre === 'recorrido') {
      // Entero: el sentido de esta vista es ver hasta dónde llegó, y un
      // encuadre que recorte la punta del recorrido no dice nada.
      for (const tramo of recorrido ?? []) {
        for (const p of tramo) enfoque.push(aMundo(p.lat, p.lng));
      }
    }

    const ajustado = encuadrar(enfoque, ancho, alto, listo.proy, {
      margen: Math.min(52, Math.max(24, Math.round(ancho * 0.11))),
      // Encuadrando a una sola persona no hace falta ver medio Malabo.
      metrosMinimos: encuadre === 'persona' ? 700 : 420,
      // La flota puede estar repartida por toda la isla, que son setenta
      // kilómetros: con el tope de siempre (14 km) se recortaría y habría taxis
      // fuera de pantalla sin que nada lo dijera.
      metrosMaximos: encuadre === 'flota' ? 90_000 : undefined,
      // El giro entra en el encuadre, no solo en el dibujo: una ruta que en
      // vertical cabe justa, en diagonal no, y sin esto se saldría media.
      rumbo: rumboMapa,
    });
    if (ajustado) return ajustado;

    // Sin nada que encuadrar (ni GPS ni referencia): el centro de Malabo.
    const { recuadro } = listo.plano;
    const centro = aMundo(
      (recuadro.sur + recuadro.norte) / 2,
      (recuadro.oeste + recuadro.este) / 2,
    );
    return {
      cx: centro[0],
      cy: centro[1],
      escala: ancho / (5_000 * listo.proy.unidadesPorMetro),
      rumbo: rumboMapa,
    };
  }, [listo, ancho, alto, origen, destino, taxi, taxis, yo, encuadre, rutaTaxi, rutaViaje,
    paradas, recorrido, rumboMapa]);

  const camara = camaraManual ?? camaraAuto;

  // ¿Se ve de cerca? Cuando el ancho visible baja de 4 km, enseñamos el número
  // de cada taxi; de lejos (la isla entera) las etiquetas emborronarían el mapa.
  const numerosVisibles = camara !== null && listo !== null
    && (ancho / (camara.escala * listo.proy.unidadesPorMetro)) < 4000;

  // Qué hay debajo de la cruz. Se avisa por efecto y no durante el dibujado
  // para no cambiar el estado de otro componente mientras React pinta éste.
  // Quien escucha guarda el dato donde no provoque un redibujado: si lo metiera
  // en su estado, cada píxel de arrastre repintaría el plano entero.
  useEffect(() => {
    if (!mira || !alMoverCentro || !listo || !camara) return;
    const { lat, lng } = listo.proy.aLatLng(camara.cx, camara.cy);
    alMoverCentro(lat, lng);
  }, [mira, alMoverCentro, listo, camara?.cx, camara?.cy]);

  // --- Mover y acercar el plano con el dedo -------------------------------
  //
  // No hay librería de mapas, así que los gestos son estos veinte renglones:
  // arrastrar mueve el centro y pellizcar (o la rueda) cambia la escala. Es
  // todo lo que hace falta, porque la cámara ya era un par de números.
  //
  // Lo delicado es el giro: cuando el plano va orientado al rumbo del coche,
  // un dedo que se mueve hacia la derecha de la PANTALLA no se mueve hacia el
  // este del MUNDO. Hay que deshacer la rotación antes de aplicar el
  // desplazamiento, o el mapa se va en diagonal.
  const dedos = useRef(new Map<number, { x: number; y: number }>());
  const pellizcoPrevio = useRef<number | null>(null);

  const mundoDesdePantalla = (dx: number, dy: number, c: Camara) => {
    const r = c.rumbo ?? 0;
    const cos = Math.cos(r);
    const sen = Math.sin(r);
    return [
      (dx * cos - dy * sen) / c.escala,
      (dx * sen + dy * cos) / c.escala,
    ] as const;
  };

  const mover = (dxPantalla: number, dyPantalla: number) => {
    setCamaraManual((previa) => {
      const base = previa ?? camaraAuto;
      if (!base) return previa;
      const [dx, dy] = mundoDesdePantalla(dxPantalla, dyPantalla, base);
      return { ...base, cx: base.cx - dx, cy: base.cy - dy };
    });
  };

  const acercar = (factor: number) => {
    setCamaraManual((previa) => {
      const base = previa ?? camaraAuto;
      if (!base || !listo) return previa;
      // Topes: por debajo no se distingue una calle de otra y por encima se ve
      // el mar. Se calculan en metros de ancho de pantalla, que es lo que
      // significa algo, y no en «niveles de zoom».
      const porMetro = listo.proy.unidadesPorMetro;
      const maxEscala = ancho / (120 * porMetro);
      const minEscala = ancho / (40_000 * porMetro);
      const escala = Math.min(maxEscala, Math.max(minEscala, base.escala * factor));
      return { ...base, escala };
    });
  };

  const alBajarDedo = (e: React.PointerEvent) => {
    dedos.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const alMoverDedo = (e: React.PointerEvent) => {
    const previo = dedos.current.get(e.pointerId);
    if (!previo) return;
    dedos.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (dedos.current.size === 1) {
      mover(e.clientX - previo.x, e.clientY - previo.y);
      return;
    }
    // Dos dedos: la distancia entre ellos es la escala. El desplazamiento se
    // deja al gesto de un dedo — mezclar los dos hace que el mapa patine al
    // levantar uno.
    if (dedos.current.size === 2) {
      const [a, b] = [...dedos.current.values()];
      const separacion = Math.hypot(a.x - b.x, a.y - b.y);
      if (pellizcoPrevio.current !== null && pellizcoPrevio.current > 0) {
        acercar(separacion / pellizcoPrevio.current);
      }
      pellizcoPrevio.current = separacion;
    }
  };

  const alLevantarDedo = (e: React.PointerEvent) => {
    dedos.current.delete(e.pointerId);
    if (dedos.current.size < 2) pellizcoPrevio.current = null;
  };

  const pantalla = (lat: number, lng: number): Punto2D =>
    aPantalla(listo!.proy.aMundo(lat, lng), camara!, ancho, alto);

  // --- Pines de categoría --------------------------------------------------
  // Solo los que caben sin pisarse. Con un catálogo de cientos de sitios,
  // dibujarlos todos sería una mancha ilegible.
  const pines = useMemo(() => {
    if (!listo || !camara) return [];
    const conPantalla = puntos
      .map((p) => ({ punto: p, xy: aPantalla(listo.proy.aMundo(p.lat, p.lng), camara, ancho, alto) }))
      .filter(({ xy }) => xy[0] > 20 && xy[0] < ancho - 20 && xy[1] > 26 && xy[1] < alto - 20)
      .sort((a, b) => (PRIORIDAD[a.punto.categoria] ?? 6) - (PRIORIDAD[b.punto.categoria] ?? 6));

    const puestos: Punto2D[] = [];
    const tope = encuadre === 'persona' ? 9 : 5;
    const elegidos = [];
    for (const candidato of conPantalla) {
      if (elegidos.length >= tope) break;
      const pisa = puestos.some(
        (q) => Math.abs(q[0] - candidato.xy[0]) < 34 && Math.abs(q[1] - candidato.xy[1]) < 26,
      );
      if (pisa) continue;
      puestos.push(candidato.xy);
      elegidos.push(candidato);
    }
    return elegidos;
  }, [listo, camara, puntos, ancho, alto, encuadre]);

  // --- Rutas dibujadas ----------------------------------------------------
  // Con FUNDA: un trazo oscuro más ancho por debajo del de color. Es lo que
  // hacen los mapas de verdad, y es lo que garantiza que la ruta se vea cruce
  // por encima de una avenida clara o de una manzana vacía.
  const trazoRuta = (
    clave: string,
    ruta: Punto[] | null,
    extremos: [Marca | { lat: number; lng: number }, Marca] | null,
    color: string,
    grosor: number,
  ) => {
    let puntosRuta: Punto[] | null = ruta;
    let discontinua = false;
    if (!puntosRuta || puntosRuta.length < 2) {
      // Sin camino calculado (o todavía calculándose) se dibuja la línea recta
      // a trazos: nunca se deja al usuario sin ninguna referencia visual.
      if (!extremos) return null;
      puntosRuta = [extremos[0], extremos[1]];
      discontinua = true;
    }
    const d = puntosRuta
      .map((p, i) => {
        const xy = pantalla(p.lat, p.lng);
        return `${i === 0 ? 'M' : 'L'}${xy[0].toFixed(1)} ${xy[1].toFixed(1)}`;
      })
      .join('');
    const ancho2 = discontinua ? grosor * 0.6 : grosor;
    return (
      <g key={clave}>
        {/* Funda ancha y opaca. Es lo que hace que la ruta se lea de un
            vistazo cruzando una avenida clara o una manzana vacía, y lo que
            distingue una trayectoria activa del resto del plano: se ve desde
            el otro lado de la pantalla, sin enfocar. */}
        <path
          d={d}
          fill="none"
          stroke="#08080a"
          strokeWidth={ancho2 + 8}
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity={0.95}
        />
        <path
          d={d}
          fill="none"
          stroke={color}
          strokeWidth={ancho2}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={discontinua ? '7 8' : undefined}
        />
      </g>
    );
  };

  // Rumbo del coche: hacia el siguiente punto de su ruta, o hacia la recogida
  // si todavía no hay ruta calculada.
  //
  // El coche solo manda su posición cada 10-30 s (PanelConductor): entre dos
  // lecturas moviéndose de verdad hay cientos de metros, pero parado (o casi)
  // el único cambio entre lecturas es el ruido del GPS, unos pocos metros en
  // cualquier dirección — y ESO sí que hace temblar la flecha sin que el
  // coche se haya movido. Por debajo de un puñado de píxeles en pantalla se
  // descarta el nuevo rumbo y se mantiene el último válido.
  const UMBRAL_RUMBO_PX = 5;
  const ultimoRumbo = useRef(0);
  const rumboTaxi = (): number => {
    // Si viene el rumbo del GPS —el mapa del propio taxista— manda ese: es
    // hacia dónde apunta el coche de verdad, no hacia dónde va la carretera.
    // Antes se deducía siempre del siguiente punto de la ruta, y sin ruta
    // —parado, en servicio y esperando— no había nada que deducir: el coche se
    // quedaba mirando al este, que es lo que se ve en la pantalla del taxista
    // nada más entrar.
    //
    // Se le restan 90° porque el coche se dibuja apuntando al este (+X) y el
    // rumbo del GPS se mide desde el norte; y se le resta el giro del plano,
    // porque cuando el plano ya va orientado al rumbo, el coche tiene que
    // quedarse mirando hacia arriba y no girar dos veces.
    const suyo = rumboCoche ?? rumbo;
    if (suyo !== null && Number.isFinite(suyo)) {
      ultimoRumbo.current = suyo - 90 - (rumboMapa * 180) / Math.PI;
      return ultimoRumbo.current;
    }
    if (!taxi) return ultimoRumbo.current;
    const siguiente = rutaTaxi && rutaTaxi.length > 1 ? rutaTaxi[1] : origen;
    if (!siguiente) return ultimoRumbo.current;
    const a = pantalla(taxi.lat, taxi.lng);
    const b = pantalla(siguiente.lat, siguiente.lng);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (Math.hypot(dx, dy) < UMBRAL_RUMBO_PX) return ultimoRumbo.current;
    ultimoRumbo.current = (Math.atan2(dy, dx) * 180) / Math.PI;
    return ultimoRumbo.current;
  };

  const hayPlano = listo !== null && camara !== null && ancho > 0 && alto > 0;


  return (
    <div ref={contenedor} className="mapa-svg" data-vias={listo?.plano.vias.length ?? 0}>
      {hayPlano ? (
        <svg
          viewBox={`0 0 ${ancho} ${alto}`}
          width={ancho}
          height={alto}
          role="img"
          aria-label="Plano de Malabo"
          className="mapa-lienzo"
          onPointerDown={alBajarDedo}
          onPointerMove={alMoverDedo}
          onPointerUp={alLevantarDedo}
          onPointerCancel={alLevantarDedo}
          onWheel={(e) => acercar(e.deltaY < 0 ? 1.15 : 1 / 1.15)}
        >
          {/* El plano, en coordenadas de mundo: un solo `transform` lo mueve
              todo. `vector-effect` mantiene el grosor de las calles al hacer
              zoom, que es lo que evita que se conviertan en manchas. */}
          <g transform={transformacion(camara!, ancho, alto)}>
            {/* En CLARO: fondo azul (mar entero) + la isla en verde encima,
                cosida de las costas (evenodd, así las lagunas quedan huecas y
                azules). En OSCURO: fondo tierra + las bandas de agua de siempre,
                que sobre el plano oscuro se leen como orilla. */}
            <rect x={-9e4} y={-9e4} width={18e4} height={18e4}
              fill={claro ? tema.mar : tema.tierra} />
            {claro && listo!.trazados.isla !== ''
              ? <path d={listo!.trazados.isla} fill={tema.tierra} fillRule="evenodd" />
              : <path d={listo!.trazados.mar} fill={tema.mar} />}
            <path
              d={listo!.trazados.costa}
              fill="none"
              stroke={tema.costa}
              strokeWidth={1.5}
              vectorEffect="non-scaling-stroke"
            />
            {[4, 3, 2, 1].map((clase) => (
              <path
                key={clase}
                d={listo!.trazados.porClase[clase]}
                fill="none"
                stroke={tema.vias[clase].color}
                strokeWidth={tema.vias[clase].grosor}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {/* El contorno del Distrito de Malabo, en línea de puntos: encima
                de las calles para que se lea el límite, pero discreta —es una
                referencia de «hasta aquí es Malabo», no una calle más—. */}
            {listo!.trazados.limite !== '' && (
              <path
                d={listo!.trazados.limite}
                fill="none"
                stroke={tema.limite}
                strokeWidth={1.4}
                strokeDasharray="5 4"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </g>

          {/* Pines de sitios conocidos: caja con la sigla de su categoría y un
              triángulo que apunta al punto exacto. */}
          {pines.map(({ punto, xy }) => {
            const { icono, relleno, color } = estiloCategoria(punto.categoria);
            return (
              <g
                key={punto.id}
                transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}
                opacity={encuadre === 'persona' ? 1 : 0.6}
              >
                <path d="M0 3 L-3.4 -1 L3.4 -1 Z" fill={color} opacity={0.9} />
                <rect x={-11} y={-21} width={22} height={20} rx={6} fill="#0c0c0f" stroke={color} strokeWidth={1.4} />
                {/* El dibujo viene en rejilla de 24 y aquí cabe en 14: se
                    coloca la esquina en (-7,-18) y se escala. El grosor del
                    trazo se compensa para que no adelgace al encoger. */}
                <g transform="translate(-7,-18) scale(0.583)">
                  <path
                    d={icono}
                    fill={relleno ? color : 'none'}
                    stroke={relleno ? 'none' : color}
                    strokeWidth={3.4}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              </g>
            );
          })}

          {/* Por dónde anduvo el taxi. Cada tramo por separado, sin unir los
              huecos, y con un punto en el principio y el final de cada uno:
              en un recorrido de un mes, media ciudad pintada de naranja no
              dice nada si no se ve dónde arrancó cada trozo.

              Se pinta SIEMPRE que llegue la traza, no solo con el encuadre
              de recorrido: la mesa del operador dibuja viajes sobre el plano
              de la flota (06/10), y atarlo al encuadre los hacía invisibles
              sin ningún error en ninguna parte. */}
          {(recorrido ?? []).map((tramo, i) => {
            const xy = tramo.map((p) => pantalla(p.lat, p.lng));
            const d = xy
              .map((q, j) => `${j === 0 ? 'M' : 'L'}${q[0].toFixed(1)} ${q[1].toFixed(1)}`)
              .join('');
            return (
              <g key={`rastro-${i}`}>
                {/* La funda oscura va de una pieza, por debajo de todo: si se
                    dibujara por segmentos, cada trozo taparía el borde del
                    anterior y la línea saldría mordida. */}
                <path d={d} fill="none" stroke="#08080a" strokeWidth={7.5}
                  strokeLinecap="round" strokeLinejoin="round" opacity={0.9} />
                {/* Y el color Y EL GROSOR, segmento a segmento: cada trozo
                    lleva el de las veces que pasó por ahí. La intensidad se ve
                    por partida doble —color de calor y línea más gruesa donde
                    más repite—, para leerse de un vistazo aunque haya pocas
                    pasadas. */}
                {xy.slice(1).map((q, j) => {
                  const pasadas = Math.max(tramo[j].n ?? 1, tramo[j + 1].n ?? 1);
                  return (
                    <line
                      key={j}
                      x1={xy[j][0]} y1={xy[j][1]} x2={q[0]} y2={q[1]}
                      stroke={colorDeCalor(pasadas, maxPasadas)}
                      strokeWidth={anchoDeCalor(pasadas, maxPasadas)}
                      strokeLinecap="round"
                    />
                  );
                })}
                {/* Zona de toque ANCHA e invisible por segmento, solo cuando se
                    puede interrogar el recorrido: una línea de 3 px es imposible
                    de acertar con el dedo, y el servidor ya ajusta al punto más
                    cercano, así que basta tocar cerca del trozo. */}
                {alTocarRecorrido && xy.slice(1).map((q, j) => {
                  const mlat = (tramo[j].lat + tramo[j + 1].lat) / 2;
                  const mlng = (tramo[j].lng + tramo[j + 1].lng) / 2;
                  return (
                    <line
                      key={`toque-${j}`}
                      x1={xy[j][0]} y1={xy[j][1]} x2={q[0]} y2={q[1]}
                      stroke="transparent" strokeWidth={16} strokeLinecap="round"
                      style={{ cursor: 'pointer' }}
                      onClick={() => alTocarRecorrido(mlat, mlng)}
                      // Sin esto el `onPointerDown` del SVG arranca un paneo y
                      // captura el puntero, y el `onClick` de la línea no llega
                      // a dispararse: por eso tocar la traza no abría la
                      // llamada. Los taxis y las esperas ya lo hacían.
                      onPointerDown={(ev) => ev.stopPropagation()}
                    />
                  );
                })}
                <circle cx={xy[0][0]} cy={xy[0][1]} r={4} fill="#7ee081" stroke="#08080a" strokeWidth={1.5} />
                <circle cx={xy[xy.length - 1][0]} cy={xy[xy.length - 1][1]} r={4}
                  fill="#ff6b6b" stroke="#08080a" strokeWidth={1.5} />
              </g>
            );
          })}

          {/* La cabeza del trazo mientras se dibuja al reproducir: un disco
              ámbar con halo, en la punta de lo ya revelado. */}
          {animacion && (() => {
            const [ax, ay] = pantalla(animacion.lat, animacion.lng);
            return (
              <g>
                <circle cx={ax} cy={ay} r={11} fill="#ffb020" opacity={0.25} />
                <circle cx={ax} cy={ay} r={6} fill="#ffb020" stroke="#08080a" strokeWidth={2} />
              </g>
            );
          })()}

          {/* La llamada de un punto tocado: un globo con el barrio y la hora,
              anclado al sitio con un pico. Se coloca encima del punto, o debajo
              si arriba no cabe, y se recorta a los bordes del plano. */}
          {nota && (() => {
            const [nx, ny] = pantalla(nota.lat, nota.lng);
            const W = 186;
            const H = nota.sub ? 56 : 40;
            const arriba = ny - H - 16 >= 0;
            const bx = Math.max(6, Math.min(ancho - W - 6, nx - W / 2));
            const by = arriba ? ny - H - 12 : ny + 12;
            return (
              <g>
                {/* El pico, del globo al punto. */}
                <line x1={nx} y1={ny} x2={nx} y2={arriba ? by + H : by}
                  stroke="#ffb020" strokeWidth={1.5} />
                <circle cx={nx} cy={ny} r={5} fill="#ffb020" stroke="#08080a" strokeWidth={2} />
                <foreignObject x={bx} y={by} width={W} height={H} style={{ overflow: 'visible' }}>
                  <div className="mapa-llamada">
                    <div className="mapa-llamada-texto">
                      <b>📍 {nota.titulo}</b>
                      {nota.sub && <small>{nota.sub}</small>}
                    </div>
                    <button
                      type="button" className="mapa-llamada-cerrar"
                      aria-label="Cerrar" onClick={() => alCerrarNota?.()}
                    >
                      ✕
                    </button>
                  </div>
                </foreignObject>
              </g>
            );
          })()}

          {/* Rutas. En cada fase importa una sola: la del coche viniendo, o la
              del viaje. Dibujar las dos a la vez sería ruido. */}
          {/* Las trayectorias ACTIVAS —el coche viniendo, o el viaje en
              curso— van gruesas de verdad. Es lo que se mira conduciendo, de
              reojo y con sol: un trazo fino se pierde entre las calles. La
              del plano de fondo, cuando todavía no hay viaje, sigue siendo
              fina y clara: es una referencia, no una instrucción. */}
          {encuadre === 'recogida' && taxi && origen
            && trazoRuta('recogida', rutaTaxi, [taxi, origen], '#ffb020', 8)}
          {encuadre !== 'recogida' && origen && destino
            && trazoRuta(
              'viaje',
              rutaViaje,
              [desdeViaje ?? origen, destino],
              encuadre === 'viaje' ? '#ffb020' : '#f7f5f2',
              encuadre === 'viaje' ? 8 : 3.5,
            )}

          {/* Paradas del taxi compartido: numeradas, la propia en ámbar. */}
          {encuadre === 'viaje' && (paradas ?? []).map((parada, i) => {
            const xy = pantalla(parada.lat, parada.lng);
            return (
              <g key={`parada-${i}`} transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}>
                <circle
                  r={8.5}
                  fill="#0a0a0b"
                  stroke={parada.esTuya ? '#ffb020' : 'rgba(247,245,242,.45)'}
                  strokeWidth={parada.esTuya ? 2.2 : 1.4}
                />
                <text
                  y={3.2}
                  textAnchor="middle"
                  fill={parada.esTuya ? '#ffb020' : 'rgba(247,245,242,.6)'}
                  className="parada-numero"
                >
                  {i + 1}
                </text>
              </g>
            );
          })}

          {/* Destino: cuadrado blanco. */}
          {destino && (() => {
            const xy = pantalla(destino.lat, destino.lng);
            const et = etiquetasExtremos?.destino;
            return (
              <g transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}>
                <rect x={-9} y={-9} width={18} height={18} rx={3} fill="#0a0a0b" />
                <rect x={-6} y={-6} width={12} height={12} rx={2} fill="#f7f5f2" />
                {et && (
                  <text
                    x={13} y={-1} fontSize={11} fontWeight={700} fill="#ff9a9a"
                    stroke="#0a0a0b" strokeWidth={3} paintOrder="stroke"
                  >
                    {et.titulo}
                    {et.sub && (
                      <tspan x={13} dy={13} fontSize={10} fontWeight={400} fill="#f1dcdc">{et.sub}</tspan>
                    )}
                  </text>
                )}
              </g>
            );
          })()}

          {/* Dónde va quien mira, mientras va dentro del taxi. Azul y redondo,
              deliberadamente distinto del coche ámbar: en ningún momento puede
              leerse como «ahí está el taxista», que es justo lo que se dejó de
              enseñar al subir. Va por encima de la ruta y por debajo del
              destino. */}
          {yo && (() => {
            const xy = pantalla(yo.lat, yo.lng);
            return (
              <g transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}>
                <circle r={13} fill="#4a9eff" opacity={0.22} />
                {/* La misma cara, en azul: sigue siendo una persona, y es la
                    misma persona. Lo que cambia es que ahora la mira desde
                    dentro del coche. */}
                <Cara radio={8} color="#4a9eff" />
              </g>
            );
          })()}

          {/* El pasajero: una cara sonriente donde está él. Antes era un punto
              ámbar, y un punto dice «aquí hay algo»; la cara dice «aquí hay
              ALGUIEN», que es lo que hay que distinguir de un sitio, de una
              parada o de un destino mirando el plano en marcha.

              El anillo sigue latiendo mientras se busca taxi o mientras la
              posición es la de ahora mismo y no la de cuando pidió. */}
          {origen && (() => {
            const xy = pantalla(origen.lat, origen.lng);
            const et = etiquetasExtremos?.origen;
            return (
              <g transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}>
                {(buscando || origenEnVivo) && (
                  <circle r={26} fill="#ffb020" className="pulso-origen" />
                )}
                <Cara radio={9.5} />
                <circle r={13} fill="none" stroke="#ffb020" strokeWidth={1.5} opacity={0.5} />
                {et && (
                  <text
                    x={14} y={-1} fontSize={11} fontWeight={700} fill="#8fe6a0"
                    stroke="#0a0a0b" strokeWidth={3} paintOrder="stroke"
                  >
                    {et.titulo}
                    {et.sub && (
                      <tspan x={14} dy={13} fontSize={10} fontWeight={400} fill="#d7f0dd">{et.sub}</tspan>
                    )}
                  </text>
                )}
              </g>
            );
          })()}

          {/* La flota, para la consola del operador. Puntos y no coches: a
              treinta taxis en pantalla, el dibujo del coche se convierte en
              una mancha y deja de poderse distinguir uno de otro. Ámbar el que
              está libre, apagado el que lleva a alguien — es la única pregunta
              que se hace quien despacha.

              La matrícula va al lado, pequeña: sin ella el mapa dice que «hay
              un taxi ahí» pero no cuál, y el operador no puede llamarle. */}
          {/* Las esperas, DEBAJO de la flota: un taxi encima de una espera
              es exactamente lo que el operador quiere poder tocar. La viva
              late en rojo con su tiempo al lado; la que murió sin oferta
              queda como una brasa apagada, que es lo que es. */}
          {/* El stopPropagation del pointerdown es lo que hace tocables los
              puntos: el plano captura el puntero para el arrastre
              (setPointerCapture) y, capturado, el click se dispara en el
              contenedor y no en el punto — el toque no llegaba nunca. */}
          {(esperas ?? []).map((e) => {
            const xy = pantalla(e.lat, e.lng);
            return (
              <g
                key={`esp-${e.viva ? 'v' : 'm'}-${e.id}`}
                transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}
                onClick={() => alTocarEspera?.(e.id, e.viva)}
                onPointerDown={alTocarEspera ? (ev) => ev.stopPropagation() : undefined}
                style={alTocarEspera ? { cursor: 'pointer' } : undefined}
              >
                {e.viva && <circle r={22} fill="#ff5a5a" className="pulso-origen" />}
                <circle
                  r={e.viva ? 7 : 5}
                  fill={e.viva ? '#ff5a5a' : '#6e3a3a'}
                  stroke="#16161a"
                  strokeWidth={2}
                />
                {e.viva && e.etiqueta && (
                  <text
                    x={11} y={4} fontSize={11} fill="#ff8a8a"
                    stroke="#16161a" strokeWidth={3} paintOrder="stroke"
                  >
                    {e.etiqueta}
                  </text>
                )}
              </g>
            );
          })}

          {(taxis ?? []).map((t) => {
            const xy = pantalla(t.lat, t.lng);
            return (
              <g
                key={t.id}
                transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}
                onClick={() => alTocarTaxi?.(t.id)}
                onPointerDown={alTocarTaxi ? (ev) => ev.stopPropagation() : undefined}
                style={alTocarTaxi ? { cursor: 'pointer' } : undefined}
              >
                {/* Lleno = reportando ahora; hueco (en el color de su estado) =
                    posición vieja. Libre en ámbar, con pasajero en gris. */}
                <circle
                  r={7}
                  fill={t.atenuado ? 'none' : (t.libre ? '#ffb020' : '#5a5a64')}
                  stroke={t.atenuado ? (t.libre ? '#ffb020' : '#8a8a94') : '#16161a'}
                  strokeWidth={2}
                />
                {/* Al acercar: su número (grande, lo que usa la central) o,
                    si no lo tiene, la matrícula. Ámbar si está libre, oscuro si
                    lleva a alguien. De lejos no se pinta, para no emborronar. */}
                {numerosVisibles && (t.numeroTaxi ?? t.matricula) !== null && (
                  <text
                    x={11} y={t.numeroTaxi != null ? 5 : 4}
                    fontSize={t.numeroTaxi != null ? 14 : 11}
                    fontWeight={t.numeroTaxi != null ? 700 : 400}
                    fill={t.libre ? '#ffb020' : '#44454c'}
                    stroke="#16161a"
                    strokeWidth={3}
                    paintOrder="stroke"
                  >
                    {t.numeroTaxi ?? t.matricula}
                  </text>
                )}
              </g>
            );
          })}

          {/* El coche, orientado según su rumbo. Desaparece en cuanto el
              pasajero sube: a partir de ahí su posición no es asunto de nadie
              (por eso quien usa el mapa deja de pasar `taxi`).

              El dibujo vive en `Coche.tsx`: eran ciento y pico líneas que
              enterraban este fichero, y sacarlo permite verlo GRANDE en la
              galería, que es la única forma de juzgar un dibujo de treinta
              píxeles. El `+ 90` del giro es la diferencia entre `rumboTaxi()`,
              que mide desde el este, y el coche, que se dibuja apuntando
              arriba. */}
          {taxi && (() => {
            const xy = pantalla(taxi.lat, taxi.lng);
            return (
              <g transform={`translate(${xy[0].toFixed(1)},${xy[1].toFixed(1)})`}>
                <g transform={`rotate(${(rumboTaxi() + 90).toFixed(1)})`}>
                  <Coche escala={0.95} />
                </g>
              </g>
            );
          })()}
        </svg>
      ) : (
        <p className="mapa-cargando">Cargando el plano de Malabo…</p>
      )}
      {/* La cruz, clavada en el centro y sin interceptar el dedo: lo que se
          arrastra es el plano que hay debajo. */}
      {mira && (
        <div className="mapa-mira" aria-hidden="true">
          <svg viewBox="-20 -20 40 40" width={40} height={40}>
            <circle r={13} fill="none" stroke="#ffb020" strokeWidth={2} />
            <line x1={-19} y1={0} x2={-6} y2={0} stroke="#ffb020" strokeWidth={2} />
            <line x1={6} y1={0} x2={19} y2={0} stroke="#ffb020" strokeWidth={2} />
            <line x1={0} y1={-19} x2={0} y2={-6} stroke="#ffb020" strokeWidth={2} />
            <line x1={0} y1={6} x2={0} y2={19} stroke="#ffb020" strokeWidth={2} />
            <circle r={2} fill="#ffb020" />
          </svg>
        </div>
      )}

      {/* Acercar y alejar con dos botones (pedido el 06/10). El gesto del
          pellizco ya existía, pero con ratón no hay pellizco, y en un móvil
          con una mano tampoco: dos botones no le sobran a nadie. Llaman a la
          misma `acercar` de siempre, con sus topes. */}
      {listo !== null && (
        <div className="mapa-zum">
          <button type="button" aria-label="Acercar" onClick={() => acercar(1.5)}>+</button>
          <button type="button" aria-label="Alejar" onClick={() => acercar(1 / 1.5)}>−</button>
        </div>
      )}

      {/* Solo cuando hay algo que deshacer: un botón permanente para «centrar»
          en un mapa que ya está centrado es ruido. */}
      {camaraManual !== null && (
        <button
          type="button"
          className="mapa-recentrar"
          onClick={() => setCamaraManual(null)}
        >
          Volver al encuadre
        </button>
      )}
      {/* Rosa de los vientos. Aparece solo cuando hay rumbo que seguir, que es
          conduciendo: un mapa que gira sin decir dónde está el norte
          desorienta más de lo que orienta. Y tocarla clava el norte arriba,
          porque girando se conduce pero mirando el plano parado se entiende
          peor. La aguja apunta siempre al norte de verdad. */}
      {rumboAplicado !== null && (
        <button
          type="button"
          className="mapa-brujula"
          onClick={() => setNorteFijo((fijo) => !fijo)}
          aria-label={norteFijo
            ? 'Norte fijo arriba. Tocar para girar el plano con el coche.'
            : 'El plano gira con el coche. Tocar para fijar el norte arriba.'}
          aria-pressed={norteFijo}
        >
          <svg viewBox="-18 -18 36 36" width={36} height={36} aria-hidden="true">
            <circle
              r={17}
              fill="rgba(8,8,10,0.72)"
              stroke={norteFijo ? '#ffb020' : 'rgba(247,245,242,0.25)'}
            />
            {/* La aguja y su «N» giran juntas: siempre señalan el norte de
                verdad, esté el plano como esté. */}
            <g transform={`rotate(${((-rumboMapa * 180) / Math.PI).toFixed(1)})`}>
              <path d="M0 -9 L3.5 3 L0 1 L-3.5 3 Z" fill="#ff6b6b" />
              <path d="M0 9 L3.5 -3 L0 -1 L-3.5 -3 Z" fill="rgba(247,245,242,0.5)" />
              <text x={0} y={-10.5} textAnchor="middle" fontSize={7} fill="#ff6b6b">N</text>
            </g>
          </svg>
        </button>
      )}
      <span className="mapa-atribucion">Calles © OpenStreetMap</span>
    </div>
  );
}

// Color de una parte del recorrido según cuántas veces pasó el taxi por ahí:
// de azul lo que hizo una sola vez a rojo lo que más repite.
//
// Se recorre el tono de HSL de 220° a 0°, que pasa por cian, verde y amarillo.
// Es la rampa de siempre de los mapas de calor y se lee sin leyenda; un
// degradado directo de azul a rojo pasaría por morados que no ordenan —nadie
// sabe si un violeta es más o menos que un magenta—.
//
// Y la escala arranca en la SEGUNDA pasada: `(n - 1) / (max - 1)`. Si arrancara
// en la primera, un recorrido sin ninguna repetición saldría entero rojo,
// diciendo «esta es su ruta de siempre» de un camino que hizo una vez.
export function colorDeCalor(pasadas: number, maxPasadas: number): string {
  if (maxPasadas <= 1) return 'hsl(220 90% 62%)';
  const t = Math.min(1, Math.max(0, (pasadas - 1) / (maxPasadas - 1)));
  return `hsl(${(220 * (1 - t)).toFixed(0)} 90% ${(62 - 6 * t).toFixed(0)}%)`;
}

// El GROSOR por intensidad, para que la ruta de siempre destaque aunque el
// color no baste (en gama baja, con sol, o para quien no distingue bien el
// rojo del verde). Va de 3 px lo que hizo una vez a 6 px lo que más repite, por
// debajo de la funda oscura de 7,5 px que le da borde. Arranca en la segunda
// pasada, igual que el color.
export function anchoDeCalor(pasadas: number, maxPasadas: number): number {
  if (maxPasadas <= 1) return 3;
  const t = Math.min(1, Math.max(0, (pasadas - 1) / (maxPasadas - 1)));
  return 3 + 3 * t;
}
