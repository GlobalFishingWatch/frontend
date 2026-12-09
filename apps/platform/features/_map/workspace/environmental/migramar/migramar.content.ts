import { CATEGORIES } from 'features/_reports/tabs/environment/migramar/migramar.utils'

// Long help texts for the Species Monitoring Plan (CMAR / MigraMar). Only en and es exist;
// other languages fall back to en.
// TODO(content): "more information", Plan and toolkit links are pending

export type MigramarInfoContent = Record<'en' | 'es', { title: string; html: string }>

const swatch = (category: number) =>
  `<span style="display:inline-block;width:1rem;height:1rem;border-radius:0.5rem;background:${CATEGORIES[category]}"></span>`

export const MIGRAMAR_PLAN_INFO: MigramarInfoContent = {
  en: {
    title: 'Species Monitoring Plan',
    html: `
      <p>Virtual indicator platform for the Regional Monitoring Plan for Priority Species of the Eastern Tropical Pacific, developed by MigraMar for the Eastern Tropical Pacific Marine Corridor (CMAR). This work was made possible through the collaboration of multiple stakeholders across the region who took part in the participatory processes and who are currently contributing the data that feed this platform.</p>
      <h2>Objective</h2>
      <p>The objective of this tool is to centralize biological monitoring data from different countries and institutions, facilitate the comparison of indicators across space and time, and support Marine Protected Area (MPA) managers and decision-makers in assessing population trends of priority species, in order to evaluate the effectiveness of management and conservation actions in the Eastern Tropical Pacific.</p>
      <p><strong>Leading partners:</strong> Eastern Tropical Pacific Marine Corridor (CMAR), MigraMar, Global Fishing Watch.</p>
      <p><strong>Sponsors:</strong> Bezos Earth Fund, Re:wild.</p>
      <h2>How to cite this information?</h2>
      <p>Cite the platform when you use general information or information from several indicators:</p>
      <p><em>CMAR (Eastern Tropical Pacific Marine Corridor)-MigraMar (2026). Regional indicators of the Regional Monitoring Plan for Priority Species of the Eastern Tropical Pacific. Available on Global Fishing Watch Marine Manager: [URL]. Accessed on [date].</em></p>
      <p>If you use data from one or more specific indicators, also cite the institution that owns those data, using the data sources listed below the analysis of each indicator:</p>
      <p><em>[Data-owning institution] ([year]). [Indicator name] of [species] in [area], [first year]–[last year]. In: CMAR (Eastern Tropical Pacific Marine Corridor)-MigraMar (eds.): Regional indicators of the Regional Monitoring Plan for Priority Species of the Eastern Tropical Pacific. Available on Global Fishing Watch Marine Manager: [indicator URL]. Accessed on [date].</em></p>
    `,
  },
  es: {
    title: 'Plan de Monitoreo de Especies',
    html: `
      <p>Plataforma virtual de indicadores del Plan Regional de Monitoreo de Especies Prioritarias del Pacífico Este Tropical desarrollado por MigraMar para el Corredor Marino del Pacífico Este Tropical (CMAR). Este trabajo ha sido construido gracias a la colaboración de múltiples actores a lo largo de la región que estuvieron presentes en los procesos participativos y que actualmente están aportando datos que alimentan esta plataforma.</p>
      <h2>Objetivo</h2>
      <p>El objetivo de esta herramienta es centralizar datos de monitoreo biológico provenientes de distintos países e instituciones, facilitar la comparación de indicadores en el espacio y el tiempo, y apoyar a los administradores de Áreas Marinas Protegidas (AMP) y a los tomadores de decisiones en la evaluación de tendencias poblacionales de especies prioritarias que permitan evaluar la eficacia de las acciones de gestión y conservación en el Pacífico Este Tropical.</p>
      <p><strong>Socios líderes:</strong> Corredor Marino del Pacífico Este Tropical (CMAR), MigraMar, Global Fishing Watch.</p>
      <p><strong>Patrocinadores:</strong> Bezos Earth Fund, Re:wild.</p>
      <h2>¿Cómo citar esta información?</h2>
      <p>Cite la plataforma cuando use información general o de varios indicadores:</p>
      <p><em>CMAR (Corredor Marino del Pacífico Este Tropical)-MigraMar (2026). Indicadores regionales del Plan Regional de Monitoreo de Especies Prioritarias del Pacífico Este Tropical. Disponible en Marine Manager de Global Fishing Watch: [URL]. Consultado el [fecha].</em></p>
      <p>Si usa los datos de uno o varios indicadores específicos, cite además a la institución propietaria de esos datos utilizando las fuentes de datos que se indican abajo del análisis de cada indicador:</p>
      <p><em>[Institución propietaria] ([año]). [Nombre del indicador] de [especie] en [área], [primer año]–[último año]. En: CMAR (Corredor Marino del Pacífico Este Tropical)-MigraMar (eds.): Indicadores regionales del Plan Regional de Monitoreo de Especies Prioritarias del Pacífico Este Tropical. Disponible en Marine Manager de Global Fishing Watch: [URL del indicador]. Consultado el [fecha].</em></p>
    `,
  },
}

export const MIGRAMAR_ANALYSIS_INFO: MigramarInfoContent = {
  en: {
    title: 'How are the annual values of each indicator interpreted?',
    html: `
      <p>The graphs show the magnitude and variability of the indicator from year to year. Differences between years may be due to natural variability or to anthropogenic pressures. Interpretation should be made with judgement, considering all the variables that may influence changes in populations.</p>
      <p>There are three different statistics you can view: direct value, observed value (Permissible Range of Variation (PRV) assessment) and the value predicted by a long-term statistical trend model, where applicable.</p>
      <h2>Direct value</h2>
      <p>Shows the value for each year for indicators whose values consist of a single annual data point. E.g.: Number of green turtle nests; Southeast Pacific abundance of humpback whales.</p>
      <h2>Observed = PRV assessment</h2>
      <p>The PRV is an assessment and early-warning tool with defined interpretation categories. It compares the observed value of the indicator each year with values from its own baseline, which is built from representative historical data. It is applied when a baseline of at least 5 or 10 years is available, depending on the indicator. Until the minimum number of baseline years is reached, the categorization of annual values will not be shown (grey coloring).</p>
      <p><strong>How is the PRV built?</strong> Four percentiles are calculated from the baseline data. A percentile (a statistical measure) indicates the position of a value within the distribution of the data. To calculate them, the observations are sorted from lowest to highest and divided into the proportions defined by each percentile to identify cut-off points. For example, the 10th percentile (P10) is the value below which 10% of the observations from the reference period fall. The four percentiles (P10, P25, P50 and P75) are the thresholds for the five assessment categories.</p>
      <table>
        <thead><tr><th></th><th>Category</th><th>Range of the observed value</th><th>Interpretation</th></tr></thead>
        <tbody>
          <tr><td>${swatch(1)}</td><td>Critical</td><td>Annual value &lt; P10</td><td>The indicator is in the lowest 10% relative to the baseline. It indicates unusually low values and represents a negative change relative to its reference conditions.</td></tr>
          <tr><td>${swatch(2)}</td><td>Warning</td><td>P10 &lt; annual value &lt; P25</td><td>The indicator falls within the lowest quarter of the baseline records. It is an early-warning signal that requires follow-up.</td></tr>
          <tr><td>${swatch(3)}</td><td>Stable</td><td>P25 &lt; annual value &lt; P50</td><td>The indicator remains within its usual behavior, but below the median of the baseline. It indicates stability, with no positive or negative changes.</td></tr>
          <tr><td>${swatch(4)}</td><td>Good</td><td>P50 &lt; annual value &lt; P75</td><td>The indicator exceeds 50% of the baseline values. It indicates favorable conditions relative to its reference values.</td></tr>
          <tr><td>${swatch(5)}</td><td>Very good</td><td>&gt; P75</td><td>The indicator is in the top 25%, that is, among the best values recorded in the baseline. It indicates high values that represent a positive change relative to its reference values.</td></tr>
        </tbody>
      </table>
      <p><strong>Inverse indicators:</strong> when a higher value is negative, the scale is reversed (values &gt; P75 = Critical). This applies to bycatch, interactions with purse seine vessels and strandings.</p>
      <p>The category shows whether the value for that year is typical or unusual compared with the history of the same site and indicator. It is not an absolute rating of the species' conservation status. If an indicator falls into Critical or Warning for several consecutive years, it is advisable to review the possible causes and the management measures in place.</p>
      <h2>Predicted by the model</h2>
      <p>Shows the long-term trend of the indicator, estimated with statistical models that separate real change from variability between years, sites and sampling effort. This analysis applies to indicators that have a robust historical database. Depending on the indicator, the following are used:</p>
      <ul>
        <li>Generalized additive models (GAM) for most abundance, density, size and catch indicators. They produce a smoothed curve that can show increases, decreases or fluctuations, with established statistical parameters.</li>
        <li>Capture-recapture models for indicators that estimate population size from photo-identification of individuals.</li>
      </ul>
      <p><strong>How is it interpreted?</strong> The curve is drawn using the values predicted by the model. Its fluctuations show how the indicator fluctuates over the years. The statistical values obtained indicate whether the trend is negative or positive and statistically significant (that is, whether there is a significant change in the trend). It is normal for predicted values not to match the observed values exactly, because the model filters out the year-to-year “noise” to show the overall pattern.</p>
      <p>A model is only fitted when there are enough years and data. Otherwise, please refer to the direct value.</p>
    `,
  },
  es: {
    title: '¿Cómo se interpretan los valores anuales de cada indicador?',
    html: `
      <p>Los gráficos permiten ver la magnitud y la variabilidad del indicador año a año. Las diferencias entre años pueden deberse a la variabilidad natural o a presiones antropogénicas. La interpretación debe hacerse a discreción, tomando en cuenta todas las variables que pueden influir en cambios de las poblaciones.</p>
      <p>Hay tres estadísticos distintos que podrá observar: valor directo, valor observado (evaluación de ámbito de variación permisible (AVP)) y predicho por un modelo estadístico de tendencia a largo plazo, cuando aplique.</p>
      <h2>Valor directo</h2>
      <p>Muestra el valor para cada año de aquellos indicadores cuyos valores consisten en un único dato anual. Ej.: Número de nidos de tortuga verde; Abundancia del Pacífico Sureste de ballena jorobada.</p>
      <h2>Observado = Evaluación AVP</h2>
      <p>El AVP es una herramienta de evaluación y alerta temprana, con categorías de interpretación definidas. Compara el valor observado del indicador en un año con valores de su propia línea base, que se construye con datos históricos representativos. Se aplica cuando hay una línea base de al menos 5 o 10 años según el indicador. Mientras no se cumplan los años mínimos de línea base, no se podrá observar la categorización de los valores anuales (coloración gris).</p>
      <p><strong>¿Cómo se construye el AVP?</strong> Con los datos de la línea base se calculan cuatro percentiles. Un percentil (medida estadística) indica la posición de un valor dentro de la distribución de los datos. Para calcularlos, las observaciones se ordenan de menor a mayor y se dividen en proporciones definidas por el percentil para identificar puntos de corte. Por ejemplo, el percentil 10 (P10) es el valor por debajo del cual está el 10 % de las observaciones del período de referencia. Los cuatro percentiles (P10, P25, P50 y P75) son los límites de las cinco categorías de evaluación.</p>
      <table>
        <thead><tr><th></th><th>Categoría</th><th>Rango del valor observado</th><th>Interpretación</th></tr></thead>
        <tbody>
          <tr><td>${swatch(1)}</td><td>Crítico</td><td>Valor anual &lt; P10</td><td>El indicador se encuentra en el 10 % más bajo respecto a la línea base. Indica valores inusualmente bajos y representa un cambio negativo respecto a sus condiciones de referencia.</td></tr>
          <tr><td>${swatch(2)}</td><td>Alerta</td><td>P10 &lt; valor anual &lt; P25</td><td>El indicador queda en el cuarto más bajo de los registros de la línea base. Indica una señal de alerta temprana que requiere seguimiento.</td></tr>
          <tr><td>${swatch(3)}</td><td>Estable</td><td>P25 &lt; valor anual &lt; P50</td><td>El indicador se mantiene dentro del comportamiento habitual, pero por debajo de la mediana de la línea base. Indica estabilidad al no haber cambios positivos ni negativos.</td></tr>
          <tr><td>${swatch(4)}</td><td>Bueno</td><td>P50 &lt; valor anual &lt; P75</td><td>El indicador supera el 50 % de los valores de línea base. Indica condiciones favorables con respecto a sus valores de referencia.</td></tr>
          <tr><td>${swatch(5)}</td><td>Muy bueno</td><td>&gt; P75</td><td>El indicador se ubica en el 25 % superior, es decir, entre los mejores valores registrados de la línea base. Indica valores altos que representan un cambio positivo con respecto a sus valores de referencia.</td></tr>
        </tbody>
      </table>
      <p><strong>Indicadores inversos:</strong> cuando un valor más alto es negativo, la escala se invierte (valores &gt; P75 = Crítico). Es el caso de la captura incidental, las interacciones con embarcaciones de cerco y los varamientos.</p>
      <p>La categoría indica si el valor de ese año es habitual o inusual comparado con la historia del propio sitio e indicador. No es una calificación absoluta del estado de conservación de la especie. Si un indicador cae en Crítico o Alerta varios años seguidos, conviene revisar las posibles causas y las medidas de manejo.</p>
      <h2>Predicho por el modelo</h2>
      <p>Muestra la tendencia del indicador a largo plazo, estimada con modelos estadísticos que separan el cambio real de la variabilidad entre años, sitios y esfuerzos de muestreo. Este análisis aplica para aquellos indicadores que cuenten con una base de datos histórica robusta. Según el indicador se usan:</p>
      <ul>
        <li>Modelos aditivos generalizados (GAM) para la mayoría de los indicadores de abundancia, densidad, talla y captura. Producen una curva suavizada que puede mostrar aumentos, descensos o fluctuaciones con parámetros estadísticos establecidos.</li>
        <li>Modelos de captura-recaptura para los indicadores que estiman el tamaño de una población a partir de la foto-identificación de individuos.</li>
      </ul>
      <p><strong>¿Cómo se interpreta?</strong> La curva se dibuja con los valores que predice el modelo. Las fluctuaciones de la curva muestran las fluctuaciones del indicador con el paso de los años. Según los valores estadísticos obtenidos se conocerá si la tendencia es negativa o positiva y estadísticamente significativa (es decir, que existe un cambio significativo en la tendencia). Es normal que los valores predichos no coincidan exactamente con los observados, porque el modelo filtra el “ruido” de cada año para mostrar el patrón general.</p>
      <p>Solo se ajusta un modelo cuando hay suficientes años y datos. En caso contrario, consulte el valor directo.</p>
    `,
  },
}
