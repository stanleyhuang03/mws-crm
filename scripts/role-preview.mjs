import {readFile,writeFile} from 'node:fs/promises';
import catalog from '../demo/roles/catalog.json' with {type:'json'};
export async function preview(){
 const shell=await readFile(new URL('../demo/roles/page.html',import.meta.url),'utf8');
 return shell.replace('/*catalog*/[]',()=>JSON.stringify(catalog).replaceAll('<','\\u003c'));
}
if(import.meta.main) await writeFile(process.argv[2]||'CRM岗位视图.html',await preview());
