// Explicación de cada indicador para el botón «+»: qué es, cómo lo calcula la app (las mismas
// fórmulas de lib/kpis.ts), un ejemplo con números y para qué sirve. En palabras simples.
// El ejemplo es el fijo: con datos de la piscina o finca se usa el de lib/ejemplos.ts.

export type Indicador = { title: string; que: string; calculo: string; ejemplo: string; tip?: string };

export const INDICADORES = {
  biomasa: {
    title: "Biomasa",
    que: "Las libras de camarón que hay ahora en la piscina.",
    calculo: "Población × peso promedio del último muestreo, pasado a libras (1 lb = 453,6 g). Si todavía no hay conteo de población, usa las larvas sembradas: es el máximo posible, no lo real. Con el ciclo cerrado, muestra lo cosechado.",
    ejemplo: "600.000 camarones de 12 g = 7.200.000 g ÷ 453,6 = 15.873 lb.",
    tip: "Dice cuánto camarón tienes para vender y sirve para ajustar la ración diaria.",
  },
  peso: {
    title: "Peso promedio",
    que: "Lo que pesa en promedio un camarón de la piscina.",
    calculo: "Es el peso del último muestreo (grameo): se pesa una muestra y se divide para el número de camarones. Con el ciclo cerrado, es el peso promedio de lo cosechado.",
    ejemplo: "Una muestra de 100 camarones pesa 1.200 g → 1.200 ÷ 100 = 12 g.",
    tip: "Haz un muestreo cada semana; sin muestreo la app no sabe cuánto creció.",
  },
  crecimiento: {
    title: "Crecimiento semanal",
    que: "Cuántos gramos sube el camarón en una semana.",
    calculo: "Diferencia de peso entre los dos últimos muestreos ÷ días entre ellos × 7. Necesita al menos dos muestreos.",
    ejemplo: "El día 1 pesaba 10 g y el día 8 pesa 11,4 g → (11,4 − 10) ÷ 7 × 7 = 1,4 g por semana.",
    tip: "Si baja de una semana a otra, revisa agua, alimento y salud.",
  },
  supervivencia: {
    title: "Supervivencia",
    que: "De cada 100 larvas sembradas, cuántas siguen vivas.",
    calculo: "Último conteo de población (atarraya) ÷ larvas sembradas × 100. Suma lo que ya salió en raleos. Sin conteo no se puede saber y aparece «sin conteo».",
    ejemplo: "Sembraste 800.000 y el conteo da 600.000 → 600.000 ÷ 800.000 × 100 = 75 %.",
    tip: "Registra un conteo de población en el muestreo cuando puedas.",
  },
  poblacion: {
    title: "Población",
    que: "Cuántos camarones hay en la piscina.",
    calculo: "El último conteo de población menos los raleos posteriores. Sin conteo, usa las larvas sembradas. Con el ciclo cerrado: libras cosechadas ÷ peso promedio = animales cosechados.",
    ejemplo: "Conteo de 600.000 y luego un raleo de 100.000 → 500.000.",
  },
  densidad: {
    title: "Densidad de siembra",
    que: "Cuántas larvas se sembraron por cada metro cuadrado.",
    calculo: "Larvas sembradas ÷ (hectáreas × 10.000 m²).",
    ejemplo: "800.000 larvas en 8 ha (80.000 m²) → 800.000 ÷ 80.000 = 10 por m².",
    tip: "Más densidad pide más alimento, más oxígeno y más cuidado.",
  },
  fcr: {
    title: "FCR (conversión del alimento)",
    que: "Cuántos kilos de balanceado hicieron falta para producir un kilo de camarón. Menos es mejor.",
    calculo: "Kg de alimento dados ÷ kg de camarón ganado. Ganado = lo que hay en la piscina + lo cosechado − lo que pesaba la larva al sembrar. Sin conteo de población, el FCR sale más bajo de lo real (usa lo sembrado).",
    ejemplo: "Diste 6.000 kg de alimento y la piscina ganó 4.000 kg → 6.000 ÷ 4.000 = 1,5.",
    tip: "Si sube, se está desperdiciando alimento o hay mortalidad.",
  },
  alimento: {
    title: "Alimento total",
    que: "Todo el balanceado dado en el ciclo.",
    calculo: "Suma de los kg de cada registro de alimento (o de los descargos de bodega) desde la siembra.",
    ejemplo: "40 sacos de 25 kg = 1.000 kg.",
  },
  alimento7: {
    title: "Alimento de los últimos 7 días",
    que: "El balanceado dado en la última semana.",
    calculo: "Suma de los kg registrados en los 7 días anteriores a hoy. La flecha compara con los 7 días previos.",
    ejemplo: "Esta semana 700 kg y la anterior 625 kg → ▲ +12 %.",
    tip: "Una caída fuerte sin motivo puede ser señal de que el camarón está comiendo menos.",
  },
  cosechado: {
    title: "Cosechado",
    que: "Las libras que ya salieron de la piscina (raleos y cosecha final).",
    calculo: "Suma de las libras de cada cosecha registrada.",
    ejemplo: "Raleo de 3.000 lb + cosecha final de 12.000 lb = 15.000 lb.",
  },
  rendimiento: {
    title: "Rendimiento",
    que: "Libras producidas por cada hectárea.",
    calculo: "(Libras en la piscina + libras cosechadas) ÷ hectáreas. Con el ciclo cerrado, solo lo cosechado.",
    ejemplo: "16.000 lb en 8 ha → 2.000 lb por hectárea.",
    tip: "Sirve para comparar piscinas de distinto tamaño.",
  },
  talla: {
    title: "Talla",
    que: "Cuántos camarones enteros hacen una libra. Mientras más grande el camarón, menos entran.",
    calculo: "453,6 g (una libra) ÷ peso promedio del último muestreo.",
    ejemplo: "Camarón de 15 g → 453,6 ÷ 15 = 30 camarones por libra.",
    tip: "Es como se negocia el precio con la empacadora: compara la talla con la tabla de precios.",
  },
  referencia: {
    title: "Frente a la referencia",
    que: "Si la piscina va más adelantada o atrasada que la curva de referencia, el mismo día de cultivo.",
    calculo: "Peso del último muestreo − peso de la referencia ese día de cultivo. La referencia es la curva cargada en Ajustes o, si no hay, la mejor corrida anterior de la piscina o de la finca.",
    ejemplo: "Día 60: la piscina pesa 9,2 g y la referencia 10,1 g → −0,9 g.",
    tip: "Si se atrasa varias semanas seguidas, revisa alimento, agua y densidad.",
  },
  proyeccion: {
    title: "Cosecha estimada",
    que: "La fecha en que la piscina llegaría al peso objetivo de cosecha si sigue creciendo igual.",
    calculo: "(Peso objetivo − peso actual) ÷ crecimiento semanal × 7 = días que faltan, contados desde el último muestreo. El peso objetivo se cambia en Ajustes (20 g si no se cargó).",
    ejemplo: "Objetivo 20 g, pesa 12 g y crece 1,4 g por semana → 8 ÷ 1,4 × 7 = 40 días después del muestreo.",
    tip: "Es una estimación: cambia con cada muestreo. Sirve para planificar la cosecha y la venta.",
  },
  oxigeno: {
    title: "Oxígeno disuelto",
    que: "Cuánto oxígeno tiene el agua para que respire el camarón.",
    calculo: "Es la última lectura registrada en Agua. Se marca en rojo si está bajo el mínimo de Ajustes (normalmente 3 mg/L).",
    ejemplo: "Lectura de 2,5 mg/L con mínimo 3 → «Atender ya».",
    tip: "Suele bajar en la madrugada: mide temprano.",
  },
  ph: {
    title: "pH",
    que: "Qué tan ácida o alcalina está el agua.",
    calculo: "Es la última lectura registrada. Se marca si está fuera del rango de Ajustes (normalmente 7,5 a 8,5).",
    ejemplo: "pH 9,0 → fuera de rango.",
  },
  temperatura: {
    title: "Temperatura",
    que: "La temperatura del agua.",
    calculo: "Es la última lectura registrada. Se marca si está fuera del rango de Ajustes (normalmente 26 a 32 °C).",
    ejemplo: "24 °C → fuera de rango: el camarón come y crece menos.",
  },
  estado: {
    title: "Estado de la piscina (semáforo)",
    que: "Un resumen de si la piscina está bien atendida.",
    calculo: "Rojo «Atender ya»: agua fuera de rango o caída fuerte de supervivencia. Amarillo «Revisar»: más de 36 h sin lectura de agua, más de 10 días sin muestreo o caída del alimento. Verde «Al día»: todo registrado y en rango.",
    ejemplo: "Sembrada hace 3 días y sin lectura de agua → amarillo «Revisar».",
    tip: "En Control de piscinas, toca el «+» junto al estado para ver el motivo y qué hacer.",
  },
  costoTotal: {
    title: "Costo total",
    que: "Todo lo que lleva gastado el ciclo.",
    calculo: "Costo de la larva + alimento (a su costo de bodega) + otros costos del ciclo + la parte que le toca de los costos compartidos (prorrateo). Se calcula solo.",
    ejemplo: "Larva 1.633 + alimento 9.000 + otros 1.367 = USD 12.000.",
  },
  costoLb: {
    title: "Costo por libra",
    que: "Cuánto cuesta producir cada libra de camarón.",
    calculo: "Costo total ÷ (libras en la piscina + libras cosechadas). Aparece cuando ya hay biomasa, o sea, después del primer muestreo.",
    ejemplo: "USD 12.000 ÷ 15.000 lb = USD 0,80 por libra.",
    tip: "Compáralo con el precio de venta para saber si el ciclo gana.",
  },
  costoHaDia: {
    title: "Costo por hectárea y día",
    que: "Lo que cuesta mantener una hectárea por un día.",
    calculo: "Costo total ÷ hectáreas ÷ días de cultivo.",
    ejemplo: "USD 12.000 ÷ 8 ha ÷ 100 días = USD 15 por ha y día.",
  },
  ventas: {
    title: "Ventas",
    que: "Lo que se recibió por el camarón cosechado.",
    calculo: "Suma de libras × precio por libra de cada cosecha.",
    ejemplo: "15.000 lb × USD 1,20 = USD 18.000.",
  },
  margen: {
    title: "Margen",
    que: "Lo que queda: ventas menos costos.",
    calculo: "Ventas − costo total. Antes de cosechar siempre es negativo, porque aún no hay ventas.",
    ejemplo: "USD 18.000 − USD 12.000 = USD 6.000.",
  },
} satisfies Record<string, Indicador>;

export type IndicadorKey = keyof typeof INDICADORES;
