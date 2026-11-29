import { getProvider, type Provider } from "../api";
import { h } from "../dom";
import type { View } from "../router";
import { openNotice } from "../shell/notice";

const DEEPSEEK_PRIVACY = "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html";

/** What this installation does with the text, once the server has said which model it uses. */
function installed(p: Provider): (Node | string)[] {
  switch (p.kind) {
    case "deepseek":
      return ["En esta instalación el proveedor es DeepSeek."];
    case "local":
      return ["En esta instalación el modelo funciona en este equipo: el texto no sale de él."];
    case "offline":
      return ["Esta instalación es la demostración sin conexión: el texto no se envía a ningún proveedor."];
    case "other":
      return [`En esta instalación el proveedor es ${p.host}: se aplica su política de privacidad.`];
    default:
      return [];
  }
}

const ext = (href: string, text: string) =>
  h("a", { href, target: "_blank", rel: "noopener noreferrer", class: "ext" }, `${text} ↗`);

const section = (id: string, title: string, ...body: (Node | string)[]) =>
  h(
    "section",
    { class: "aviso-part", "aria-labelledby": id },
    h("h2", { id, class: "section-title" }, title),
    ...body,
  );

/** The notice: what Jovellanos is and is not, who answers for what, and what is stored or sent where. */
export const avisoView: View = () => {
  document.title = "Jovellanos";
  const privacy = h("button", { type: "button", class: "text-action" }, "cambiar si se guarda tu historial");
  privacy.addEventListener("click", () => openNotice());
  const heading = h("h1", { tabindex: "-1" }, "Aviso");
  // Filled in when the server says which model this installation uses.
  const provider = h("p", { "data-testid": "provider", hidden: true });
  void getProvider()
    .then((p) => {
      const text = installed(p);
      if (text.length === 0) return;
      provider.replaceChildren(...text);
      provider.hidden = false;
    })
    .catch(() => {
      /* offline from the server: the default wording above stands */
    });
  const el = h(
    "article",
    { class: "aviso", "aria-labelledby": "aviso-t" },
    h("div", { class: "aviso-head" }, heading),
    h(
      "p",
      { class: "aviso-lead" },
      "Lo esencial, sin letra pequeña: qué hace Jovellanos, qué no hace y adónde va lo que escribes.",
    ),
    section(
      "av-quien",
      "Qué es",
      h(
        "p",
        null,
        "Jovellanos es un verificador independiente. No tiene relación con el Instituto Nacional de Estadística (INE), ni el INE lo patrocina o lo respalda. Solo usa las estadísticas que el INE publica.",
      ),
    ),
    section(
      "av-alcance",
      "Lo que dice un dictamen",
      h(
        "p",
        null,
        "Un veredicto dice si las cifras que publica el INE respaldan una afirmación, y nada más. Puede dejar fuera contexto, matices o aspectos subjetivos que el INE no mide.",
      ),
      h(
        "p",
        null,
        "Cada dictamen lo redacta un modelo de inteligencia artificial y sus cifras se comprueban automáticamente con la API del INE antes de publicarse. Aun así puede equivocarse o quedarse corto: mira siempre las fuentes enlazadas.",
      ),
    ),
    section(
      "av-tuyas",
      "Tus afirmaciones",
      h(
        "p",
        null,
        "Cada afirmación es responsabilidad exclusiva de quien la escribe. Jovellanos no la hace suya, no la ha escrito y no la publica como propia: solo la contrasta con datos.",
      ),
    ),
    section(
      "av-fuente",
      "Fuente",
      h(
        "p",
        null,
        "Fuente: INE. Elaboración propia con datos extraídos del sitio web del INE (",
        ext("https://www.ine.es", "www.ine.es"),
        "), según su ",
        ext("https://www.ine.es/dyngs/AYU/index.htm?cid=125", "aviso legal"),
        ". Cada cifra enlaza a su serie y a la consulta exacta.",
      ),
    ),
    section(
      "av-datos",
      "Privacidad y datos",
      h(
        "p",
        null,
        "Jovellanos funciona en el equipo de quien lo instala: no hay ningún servidor de Jovellanos ni nadie más en medio.",
      ),
      h(
        "p",
        null,
        "Lo que escribes, cada afirmación y cada mensaje de una conversación, se envía, junto con los datos del INE que consulta, al proveedor del modelo de IA configurado. Por defecto es DeepSeek: en ese caso se aplica su ",
        ext(DEEPSEEK_PRIVACY, "política de privacidad"),
        ", según la cual trata y guarda los datos en servidores de la República Popular China, fuera de la Unión Europea. Si se configura otro proveedor, se aplica la suya; un modelo que funciona en tu equipo no saca el texto de él. Por eso no escribas datos personales, tuyos ni de nadie.",
      ),
      provider,
      h(
        "p",
        null,
        "Para investigar y comprobar las cifras, Jovellanos consulta la API pública del INE con las búsquedas que decide el modelo.",
      ),
      h(
        "p",
        null,
        "En el equipo donde funciona, Jovellanos guarda en su base de datos (un fichero SQLite) cada afirmación con su dictamen y cada conversación con sus mensajes, para que sus enlaces sigan funcionando, sin plazo de borrado. También guarda cuántas verificaciones se hacen cada hora y su coste estimado, para respetar el límite de gasto. Para olvidarlo todo, borra ese fichero (por defecto, data/jovellanos.db).",
      ),
      h(
        "p",
        null,
        "En tu navegador no hay cookies ni analítica. Tu historial (cada afirmación, su veredicto, la fecha y el enlace a su dictamen o a tu conversación) solo se guarda en este navegador si lo eliges; si no, dura mientras tienes la página abierta. Tu respuesta a esa pregunta, el tema, si plegaste el historial y si cerraste el mapa se guardan en este navegador aunque no guardes el historial, porque son ajustes que eliges tú (la AEPD no exige consentimiento para ellos). Puedes ",
        privacy,
        ", usar «Borrar mi historial» o borrar los datos del sitio desde tu navegador. Las tipografías se sirven desde el propio Jovellanos.",
      ),
    ),
    section(
      "av-grabado",
      "El grabado",
      h(
        "p",
        null,
        "La mano con la balanza procede de ",
        h("em", null, "Rechtvaardigheid (Justitia)"),
        ", grabado de Jacob Matham según Hendrick Goltzius, 1597. Rijksmuseum, RP-P-OB-27.124 (",
        ext(
          "https://commons.wikimedia.org/wiki/File:Rechtvaardigheid_(Justitia),_RP-P-OB-27.124.jpg",
          "ficha en Wikimedia Commons",
        ),
        "). Dominio público (CC0).",
      ),
    ),
    h(
      "p",
      { class: "aviso-back" },
      h("a", { href: "/", "data-link": true, class: "text-action" }, "Volver al inicio"),
    ),
  );
  heading.id = "aviso-t";
  return { el, focus: () => heading.focus({ preventScroll: true }) };
};
