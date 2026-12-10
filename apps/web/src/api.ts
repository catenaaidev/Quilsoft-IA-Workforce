export type OrderStatus='received'|'processing'|'review'|'blocked'|'approved'|'csv_generated'|'completed'|'error';
export type Order={id:string;orderNumber:string|null;client:string|null;issuedAt:string|null;status:OrderStatus;version:number;receivedAt?:string;updatedAt?:string};
export type Line={id:string;sku:string;description:string;quantity:number;unit:string;unitPrice:number|null;currency:string;technicalStatus:'approved'|'pending'|'rejected'|'missing'|'unknown'};
export type Detail={order:Order;lines:Line[];validation:{ok:boolean;errors:string[];warnings:string[];blockers:{sku:string;status:string}[]}};
export type Actor={subject:string;displayName:string;role:string};
export async function api<T>(path:string,options:RequestInit={}):Promise<T>{
 const res=await fetch(`/api${path}`,{credentials:'include',...options,headers:{...(options.body instanceof FormData?{}:{'Content-Type':'application/json'}),...(location.hostname==='localhost'||location.hostname==='127.0.0.1'?{'x-local-demo':'true'}:{}),...options.headers}});
 const contentType=res.headers.get('content-type')||'';
 const value=contentType.includes('json')?await res.json():await res.text();
 if(!res.ok)throw new Error(mensajeError(value?.error,res.status));
 return value as T;
}
/** Códigos de error de la API → frases que entiende cualquiera. Si no hay traducción, se muestra el texto que vino. */
const MENSAJES:Record<string,string>={
 UNAUTHENTICATED:'Se venció la sesión. Volvé a entrar con tu cuenta de la empresa.',
 FORBIDDEN:'Tu usuario no tiene permiso para hacer esto. Pedíselo a un administrador.',
 NOT_FOUND:'No se encontró. Puede que alguien la haya borrado o cambiado: recargá la página.',
 VERSION_CONFLICT:'Alguien cambió esta OC al mismo tiempo. Recargá la página y volvé a intentar.',
 INVALID_STATE:'La OC cambió de estado. Recargá la página.',
 WORKNET_DRAFT_INCOMPLETE:'Al CSV todavía le faltan datos: completá las celdas en amarillo.',
 CONSOLIDADA_BLOQUEADA:'Es una OC consolidada (V + J): la otra parte todavía está frenada. Se aprueban y se cargan juntas.',
 LOYAL_NOT_VERIFIED:'Todavía hay fichas técnicas que no están "Cumplida" en Loyal.',
 VALIDATION_BLOCK:'Hay líneas con datos incompletos (código, cajas o precio).',
 ORDER_NOT_APPROVED:'Primero hay que aprobar la OC.',
 WORKNET_FORMAT_NOT_VALIDATED:'Todavía no se puede generar el CSV final: un administrador tiene que registrar una prueba de importación en Worknet (menú Configuración → Integraciones).',
 CSV_NOT_PENDING:'Esta OC no tiene un CSV pendiente de cargar.',
 FINAL_ORDER_LOCKED:'La OC ya está cerrada y no se puede modificar.',
 NO_EXTRACTED_LINES_YET:'Todavía se está leyendo el documento. Esperá un momento.',
 UNSUPPORTED_TYPE:'Ese tipo de archivo no se puede leer. Usá PDF, Excel, Word, imagen, TXT o CSV.',
};
export function mensajeError(codigo:unknown,status?:number):string{
 const c=typeof codigo==='string'?codigo:'';
 if(MENSAJES[c])return MENSAJES[c];
 if(c&&!/^[A-Z_]+$/.test(c))return c;
 return status&&status>=500?'Hubo un problema en el servidor. Probá de nuevo en un minuto.':c?`No se pudo completar (${c}).`:'No se pudo completar. Probá de nuevo.';
}
export function dateText(date?:string|null){if(!date)return '—';return new Date(date+'T12:00:00').toLocaleDateString('es-AR');}
export const statusLabels:Record<OrderStatus,string>={received:'Recibida',processing:'Procesando',review:'En revisión',blocked:'Bloqueada',approved:'Aprobada',csv_generated:'CSV generado',completed:'Finalizada',error:'Error'};
