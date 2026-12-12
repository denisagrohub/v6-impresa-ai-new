/* Documenti del tavolo: compilare e mandare in firma i PDF della libreria
 * direttamente dalla chat. Il lavoro con i PDF usa pdf-lib caricata da CDN
 * (stessa scelta della PWA di firma: il bundle della chat non cresce e le
 * librerie restano cachate dal service worker di /app/gestione).
 * Tutto e' fail-open: se il PDF non ha campi leggibili il wizard lo dice
 * con un messaggio chiaro e niente viene inviato. */

const PDFLIB_URL = 'https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js';

type CostruttoreCampo = new (...args: unknown[]) => unknown;

interface PdfLibNamespace {
  PDFDocument: {
    load(
      bytes: ArrayBuffer | Uint8Array,
      opzioni?: { ignoreEncryption?: boolean; updateMetadata?: boolean },
    ): Promise<PdfLibDocumento>;
  };
  PDFTextField: CostruttoreCampo;
  PDFCheckBox: CostruttoreCampo;
  PDFDropdown: CostruttoreCampo;
  PDFRadioGroup: CostruttoreCampo;
  PDFOptionList: CostruttoreCampo;
  PDFSignature: CostruttoreCampo;
}

interface PdfLibDocumento {
  getForm(): {
    getFields(): Array<{ getName(): string }>;
    getField(nome: string): unknown;
    updateFieldAppearances(): void;
  };
  save(): Promise<Uint8Array>;
}

let pdfLibInCorso: Promise<PdfLibNamespace> | null = null;

function libreriaDaWindow(): PdfLibNamespace | null {
  const lib = (window as unknown as { PDFLib?: PdfLibNamespace }).PDFLib;
  return lib && lib.PDFDocument ? lib : null;
}

export function caricaPdfLib(): Promise<PdfLibNamespace> {
  const giaCarica = libreriaDaWindow();
  if (giaCarica) return Promise.resolve(giaCarica);
  if (pdfLibInCorso) return pdfLibInCorso;
  pdfLibInCorso = new Promise((risolvi, rifiuta) => {
    const script = document.createElement('script');
    script.src = PDFLIB_URL;
    script.onload = () => {
      const lib = libreriaDaWindow();
      if (lib) risolvi(lib);
      else rifiuta(new Error('Libreria PDF non disponibile: ricarica la pagina'));
    };
    script.onerror = () => {
      pdfLibInCorso = null;
      rifiuta(new Error('Non riesco a scaricare la libreria PDF: controlla la connessione'));
    };
    document.head.appendChild(script);
  });
  return pdfLibInCorso;
}

export interface CampoPdf {
  nome: string;
  tipo: 'testo' | 'si_no' | 'scelta' | 'firma';
  opzioni?: string[];
}

function campoNome(campo: { getName(): string }): string {
  return String(campo.getName() || '').trim();
}

/* Campi AcroForm del PDF: testo, si/no, scelta e firma. I nomi tornano
 * all'utente cosi' come sono nel documento (il firmatario li vede gia'
 * formattati dalla PWA di firma). */
export async function estraiCampiPdf(bytes: ArrayBuffer): Promise<CampoPdf[]> {
  const lib = await caricaPdfLib();
  const doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  const form = doc.getForm();
  const campi: CampoPdf[] = [];
  for (const campo of form.getFields()) {
    const nome = campoNome(campo);
    if (!nome) continue;
    if (campo instanceof lib.PDFTextField) campi.push({ nome, tipo: 'testo' });
    else if (campo instanceof lib.PDFCheckBox) campi.push({ nome, tipo: 'si_no' });
    else if (campo instanceof lib.PDFDropdown || campo instanceof lib.PDFRadioGroup || campo instanceof lib.PDFOptionList) {
      const opzioni = (campo as unknown as { getOptions(): string[] }).getOptions?.() || [];
      campi.push({ nome, tipo: 'scelta', opzioni });
    } else if (campo instanceof lib.PDFSignature || /sig|firma/i.test(nome)) {
      campi.push({ nome, tipo: 'firma' });
    }
  }
  return campi;
}

/* Compila i campi (flusso "compilo tutto io"): i valori mancati restano
 * vuoti nel PDF, nessun campo blocca l'invio. */
export async function compilaPdf(bytes: ArrayBuffer, valori: Record<string, string>): Promise<Uint8Array> {
  const lib = await caricaPdfLib();
  const doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true });
  const form = doc.getForm();
  for (const [nome, valore] of Object.entries(valori)) {
    if (!valore) continue;
    try {
      const campo = form.getField(nome);
      if (!(campo instanceof Object)) continue;
      if (campo instanceof lib.PDFTextField) {
        (campo as unknown as { setText(v: string): void }).setText(valore);
      } else if (campo instanceof lib.PDFCheckBox) {
        const casella = campo as unknown as { check(): void; uncheck(): void };
        if (/^(si|sì|s%C3%AC|x|true|1)$/i.test(valore.trim())) casella.check();
        else casella.uncheck();
      } else if (campo instanceof lib.PDFDropdown || campo instanceof lib.PDFRadioGroup) {
        (campo as unknown as { select(v: string): void }).select(valore);
      }
    } catch {
      /* campo mancante o valore non ammesso: si prosegue */
    }
  }
  try {
    form.updateFieldAppearances();
  } catch {
    /* appearence opzionale */
  }
  return doc.save();
}

export function bytesInBase64(bytes: Uint8Array): string {
  let binario = '';
  const blocco = 0x8000;
  for (let i = 0; i < bytes.length; i += blocco) {
    binario += String.fromCharCode(...Array.from(bytes.subarray(i, i + blocco)));
  }
  return btoa(binario);
}
