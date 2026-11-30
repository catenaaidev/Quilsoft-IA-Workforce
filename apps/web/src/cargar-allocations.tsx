import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { Notice } from './components';
import { leerAllocations } from './leer-allocations';

/**
 * Lee el Excel de allocations EN EL NAVEGADOR (el archivo pesa varios MB) y manda al servidor
 * solo lo necesario: por cada código Worknet, su producto, cliente y último precio. Lee únicamente
 * las columnas marcadas por Comercial: CLIENTE, CODIGO, PRODUCTO y PRECIO UNIT.
 */
export function CargarAllocations() {
  const qc = useQueryClient();
  const [estado, setEstado] = useState<{ texto: string; error?: boolean; listo?: boolean } | null>(null);
  const [trabajando, setTrabajando] = useState(false);
  const cargar = async (archivo: File) => {
    setTrabajando(true);
    try {
      const { productos, clientes, filas } = await leerAllocations(archivo, (texto) => setEstado({ texto }));
      if (!productos.length) throw new Error('El Excel no tiene códigos Worknet');
      const LOTE = 1500, lotes = Math.ceil(productos.length / LOTE);
      for (let i = 0; i < lotes; i++) {
        setEstado({ texto: `Enviando ${Math.min((i + 1) * LOTE, productos.length).toLocaleString('es-AR')} de ${productos.length.toLocaleString('es-AR')} productos…` });
        await api('/expo/historial-productos/lote', { method: 'POST', body: JSON.stringify({ inicio: i === 0, fin: i === lotes - 1, fuente: archivo.name.slice(0, 200), productos: productos.slice(i * LOTE, (i + 1) * LOTE), clientes: i === 0 ? clientes : [] }) });
      }
      setEstado({ texto: `Listo: ${productos.length.toLocaleString('es-AR')} productos y ${clientes.length} clientes, desde ${filas.toLocaleString('es-AR')} filas de "${archivo.name}".`, listo: true });
      qc.invalidateQueries({ queryKey: ['historial-estado'] });
    } catch (e) { setEstado({ texto: String((e as Error).message ?? e), error: true }); }
    finally { setTrabajando(false); }
  };
  return <section className="panel mt-5 p-6 text-sm">
    <h2 className="font-bold">Actualizar histórico de pedidos (allocations)</h2>
    <p className="mt-1 text-slate-600">Subí el Excel de allocations más reciente. Se leen solo las columnas CLIENTE, CODIGO, PRODUCTO y PRECIO UNIT.; con eso el agente traduce los productos de cada cliente a códigos Worknet y toma el precio, sin IA. Reemplaza el histórico anterior.</p>
    <label className={`btn-secondary mt-3 ${trabajando ? 'pointer-events-none opacity-50' : ''}`}>{trabajando ? 'Procesando…' : 'Elegir Excel de allocations'}
      <input type="file" hidden accept=".xlsx" disabled={trabajando} onChange={(e) => { const f = e.target.files?.[0]; if (f) cargar(f); e.target.value = ''; }} /></label>
    {estado && <div className="mt-3">{estado.error ? <Notice kind="error">{estado.texto}</Notice> : estado.listo ? <Notice kind="success">{estado.texto}</Notice> : <p className="text-slate-600">{estado.texto}</p>}</div>}
  </section>;
}
