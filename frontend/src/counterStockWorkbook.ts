export type CounterItem={itemId:string;name:string;bottleMl:number;fullBottles:number;looseMl:number;totalMl:number;active:boolean;revision:string};
export type CounterSnapshot={branchId:string;date:string;items:CounterItem[]};
export type CounterLine={itemId:string;revision:string;bottleMl:number;fullBottles:number;looseMl:number};
export type CounterChange={itemId:string;name:string;beforeMl:number;afterMl:number;differenceMl:number};

const headings=['Item ID','Item Name','Bottle Size (ML)','Full Bottles','Loose ML','Total ML','Original ML','Revision'];
export async function downloadCounterWorkbook(snapshot:CounterSnapshot) {
  const {Workbook}=await import('exceljs');
  const book=new Workbook();
  const sheet=book.addWorksheet('Bar Counter');
  sheet.addRow(headings);
  sheet.getRow(1).font={bold:true,color:{argb:'FFFFFFFF'}};
  sheet.getRow(1).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF63331E'}};
  sheet.views=[{state:'frozen',ySplit:1}];
  [39,32,20,18,16,18,18,36].forEach((width,i)=>sheet.getColumn(i+1).width=width);
  snapshot.items.forEach((item,i)=>{
    const row=sheet.addRow([item.itemId,item.name,item.bottleMl,item.fullBottles,item.looseMl,null,item.totalMl,item.revision]);
    row.getCell(6).value={formula:'D'+(i+2)+'*C'+(i+2)+'+E'+(i+2),result:item.totalMl};
    row.getCell(4).font={color:{argb:'FF92400E'}}; row.getCell(5).font={color:{argb:'FF92400E'}};
  });
  const info=book.addWorksheet('Instructions');
  info.addRows([['Branch ID',snapshot.branchId],['Business date',snapshot.date],
    ['Edit only Full Bottles and Loose ML. Loose ML must be smaller than bottle size.'],
    ['Quantities are final balances. Main Bar stock is unchanged. Download again if stock has changed.']]);
  info.getColumn(1).width=105; info.getColumn(2).width=42;
  const url=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const link=document.createElement('a'); link.href=url; link.download='bar-counter-'+snapshot.date+'.xlsx'; link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

export async function readCounterWorkbook(file:File,branch:string):Promise<{date:string;lines:CounterLine[]}> {
  if(!/\.xlsx$/i.test(file.name)||file.size>5*1024*1024) throw new Error('Choose an .xlsx file up to 5 MB.');
  const {Workbook}=await import('exceljs'); const book=new Workbook();
  try {await book.xlsx.load(await file.arrayBuffer());} catch {throw new Error('Cannot read this workbook. Download a fresh template.');}
  const sheet=book.getWorksheet('Bar Counter'), info=book.getWorksheet('Instructions');
  if(!sheet||!info||info.getCell('B1').text!==branch) throw new Error('This workbook belongs to another branch or is missing its instructions.');
  const date=info.getCell('B2').text;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid business date in workbook.');
  if(headings.some((h,i)=>sheet.getRow(1).getCell(i+1).text!==h)) throw new Error('Keep the original column headings.');
  const lines:CounterLine[]=[]; const seen=new Set<string>();
  sheet.eachRow((row,n)=>{
    if(n===1) return;
    if(n>10001) throw new Error('The workbook exceeds 10,000 items.');
    const value=(col:number)=>{const v=row.getCell(col).value; if(typeof v!=='string'&&typeof v!=='number') throw new Error('Row '+n+' contains an invalid value.'); return String(v).trim();};
    const itemId=value(1), revision=value(8);
    if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(itemId)||seen.has(itemId)||!/^[a-f0-9]{32}$/.test(revision))
      throw new Error('Row '+n+' has a duplicate or invalid item ID or revision.');
    seen.add(itemId);
    const number=(col:number)=>{const raw=value(col); if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))) throw new Error('Row '+n+' needs whole, nonnegative quantities.'); return Number(raw);};
    const size=number(3), fullBottles=number(4), looseMl=number(5), original=number(7);
    if(!size||looseMl>=size||fullBottles>1000000) throw new Error('Row '+n+' has an invalid bottle count or loose ml.');
    if(fullBottles*size+looseMl!==original) lines.push({itemId,revision,bottleMl:size,fullBottles,looseMl});
  });
  if(!seen.size) throw new Error('The workbook has no stock rows.');
  return {date,lines};
}
