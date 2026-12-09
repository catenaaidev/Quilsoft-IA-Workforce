import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient,QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter,Routes,Route } from 'react-router-dom';
import { Shell, ResumenPage, OrdenesPage, AgentesPage, IntegracionesPage, AppsPage, IntegracionesExtra } from './demo-ui';
import { LoyalSimulator } from './loyal-simulator';
import { Dashboard,Orders,NewOrder,OrderDetail,Documents,Agents,Executions,Audit,Integrations,Settings } from './pages';
import { SsoStart } from './sso-start';
import { SoloAdmin } from './rol';
import { CommercialSources } from './commercial-sources';
import { ProductCatalog } from './product-catalog';
import { PriceLists } from './price-lists';
import { Fichas, Rutinas, AhorroPage, ImpactoPage, Apps } from './paridad-pages';
import './style.css';
const queryClient=new QueryClient({defaultOptions:{queries:{retry:1,staleTime:10000,refetchOnWindowFocus:false}}});
function App(){return <QueryClientProvider client={queryClient}><BrowserRouter><Routes><Route path="/sso/start" element={<SsoStart/>}/><Route element={<Shell/>}><Route index element={<ResumenPage/>}/><Route path="panel" element={<Dashboard/>}/><Route path="ordenes" element={<OrdenesPage/>}/><Route path="ordenes-tabla" element={<Orders/>}/><Route path="ordenes/nueva" element={<Orders/>}/><Route path="ordenes/:id" element={<OrderDetail/>}/><Route path="documentos" element={<SoloAdmin><Documents/></SoloAdmin>}/><Route path="fuentes-comerciales" element={<SoloAdmin><CommercialSources/></SoloAdmin>}/><Route path="maestro-productos" element={<SoloAdmin><ProductCatalog/></SoloAdmin>}/><Route path="listas-precios" element={<SoloAdmin><PriceLists/></SoloAdmin>}/><Route path="agentes" element={<SoloAdmin><AgentesPage extra={<Agents/>}/></SoloAdmin>}/><Route path="fichas" element={<Fichas/>}/><Route path="automatizaciones" element={<SoloAdmin><Rutinas/></SoloAdmin>}/><Route path="ahorro" element={<AhorroPage/>}/><Route path="impacto" element={<ImpactoPage/>}/><Route path="apps" element={<SoloAdmin><AppsPage/></SoloAdmin>}/><Route path="ejecuciones" element={<SoloAdmin><Executions/></SoloAdmin>}/><Route path="integraciones" element={<IntegracionesPage extra={<><IntegracionesExtra/><LoyalSimulator/></>}/>}/><Route path="auditoria" element={<SoloAdmin><Audit/></SoloAdmin>}/><Route path="configuracion" element={<SoloAdmin><Settings/></SoloAdmin>}/><Route path="*" element={<div>Sección no encontrada</div>}/></Route></Routes></BrowserRouter></QueryClientProvider>}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
