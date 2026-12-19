import { it, expect, vi } from 'vitest';
import { render, fireEvent, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OriginalDocumentButton } from '@/components/dealscan/original-document';
const mocks = vi.hoisted(()=>({download:vi.fn(),logout:()=>{}}));
vi.mock('@/hooks/use-auth',()=>({useAuth:()=>({session:{access_token:'local-test'},user:{id:'owner'}})}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{storage:{from:()=>({download:mocks.download,list:async()=>({data:[{name:"original.png"}],error:null})})},auth:{onAuthStateChange:(cb:(e:string)=>void)=>{mocks.logout=()=>cb('SIGNED_OUT');return {data:{subscription:{unsubscribe:vi.fn()}}};}}}}));
it('télécharge sans lien signé et révoque le document à la déconnexion',async()=>{
  URL.createObjectURL=vi.fn(()=> 'blob:local-test'); URL.revokeObjectURL=vi.fn();
  mocks.download.mockResolvedValue({data:new Blob(['test']),error:null});
  const view=render(<QueryClientProvider client={new QueryClient()}><OriginalDocumentButton path="owner/original.png" mimeType="image/png"/></QueryClientProvider>);
  fireEvent.click(view.getByRole('button',{name:'Voir le document original'}));
  expect(await view.findByAltText('Document original du ticket')).toHaveAttribute('src','blob:local-test');
  expect(mocks.download).toHaveBeenCalledWith('owner/original.png');
  await act(async()=>{mocks.logout();});
  await waitFor(()=>expect(view.queryByAltText('Document original du ticket')).toBeNull());
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-test');
});

it('refuse un chemin appartenant à un autre utilisateur',async()=>{
  mocks.download.mockClear();
  const view=render(<QueryClientProvider client={new QueryClient()}><OriginalDocumentButton path="other/original.png" mimeType="image/png"/></QueryClientProvider>);
  expect(view.getByRole('button',{name:'Voir le document original'})).toBeDisabled();
  fireEvent.click(view.getByRole('button',{name:'Voir le document original'}));
  expect(mocks.download).not.toHaveBeenCalled();
});
