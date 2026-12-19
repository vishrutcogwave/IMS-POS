export type OpeningStockRow = {
  rowNumber:number; name:string; baseUnit:string; quantity:number; unitCost?:number;
  bottleMl?:number; minimumBottles?:number;
};
type Master = {name:string; active:boolean; base_unit:string; bottle_ml?:number; minimum_bottles:number; has_history:boolean};

const kitchen=['Item Name','Unit','Opening Quantity','Unit Cost'];
const bar=['Item Name','Bottle Size (ML)','Opening Bottles','Purchase Rate','Minimum Bottles'];
const sheetName=(store:boolean)=>store?'Main Bar':'Kitchen';

export async function downloadStockTemplate(store:boolean) {
  const {Workbook}=await import('exceljs');
  const book=new Workbook();
  const columns=store?bar:kitchen;
  const input=book.addWorksheet(sheetName(store));
  const example=book.addWorksheet('Example');
  for(const sheet of [input,example]){
    const header=sheet.addRow(columns);
    header.font={bold:true,color:{argb:'FFFFFFFF'}};
    header.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF63331E'}};
    header.height=24;
    sheet.views=[{state:'frozen',ySplit:1}];
    sheet.columns.forEach((c,i)=>{c.width=i===0?32:23;});
  }
  example.addRow(store?['Royal Stag',750,12,650,3]:['Basmati Rice','kg',25,85]);
  example.mergeCells(4,1,4,columns.length);
  example.getCell('A4').value='Example only. Enter your stock on the '+sheetName(store)+' sheet. Only that sheet is imported.';
  example.getCell('A4').alignment={wrapText:true};
  example.getRow(4).height=36;
  const url=URL.createObjectURL(new Blob([await book.xlsx.writeBuffer()],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=(store?'main-bar':'kitchen')+'-opening-stock.xlsx';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

// Keep support for previously downloaded kitchen CSVs.
function csvLine(line:string) {
  const cells:string[]=[];
  let value='',quoted=false;
  for(let i=0;i<line.length;i++){
    const ch=line[i];
    if(ch==='"'&&line[i+1]==='"'&&quoted){value+='"';i++;}
    else if(ch==='"') quoted=!quoted;
    else if(ch===','&&!quoted){cells.push(value.trim());value='';}
    else value+=ch;
  }
  if(quoted) throw new Error('Check the quotation marks in the CSV.');
  return [...cells,value.trim()];
}

export async function readStock(file:File,store:boolean,masters:Master[]) {
  if(file.size>5*1024*1024) throw new Error('Use a stock file up to 5 MB.');
  const lines:{number:number;cells:string[]}[]=[];
  const csv=!store&&/\.csv$/i.test(file.name);
  if(csv){
    (await file.text()).replace(/^\uFEFF/,'').split(/\r?\n/).forEach((line,i)=>{
      if(line.trim()) lines.push({number:i+1,cells:csvLine(line)});
    });
  } else {
    if(!/\.xlsx$/i.test(file.name)) throw new Error('Choose an Excel .xlsx workbook.');
    const {Workbook}=await import('exceljs');
    const book=new Workbook();
    try {await book.xlsx.load(await file.arrayBuffer());}
    catch {throw new Error('Cannot open this workbook. Download a fresh Excel template.');}
    const sheet=book.getWorksheet(sheetName(store));
    if(!sheet) throw new Error('Use the '+sheetName(store)+' template and keep its sheet name.');
    sheet.eachRow((row,number)=>{
      const cells:string[]=[];
      row.eachCell((cell,col)=>{
        if(cell.value==null||cell.text.trim()==='')return;
        if(typeof cell.value!=='number'&&typeof cell.value!=='string')
          throw new Error('Row '+number+' · '+cell.address+' must contain plain text or a number, without formulas.');
        cells[col-1]=String(cell.value).trim();
      });
      if(cells.length) lines.push({number,cells});
      if(lines.length>501)throw new Error('Import up to 500 rows at once.');
    });
  }
  const header=lines.shift();
  if(!header||(!csv&&header.number!==1)) throw new Error('Keep the column headings in row 1.');
  const keys=Array.from(header.cells,v=>(v||'').toLowerCase().replace(/[ _()-]/g,''));
  const expected=store?['itemname','bottlesizeml','openingbottles','purchaserate','minimumbottles']:['itemname','unit','openingquantity','unitcost'];
  const aliases:Record<string,string>={name:'itemname',item:'itemname',baseunit:'unit',quantity:'openingquantity',openingstock:'openingquantity',cost:'unitcost'};
  const columns=keys.map(k=>csv?aliases[k]||k:k);
  if(new Set(columns).size!==columns.length||expected.some(k=>!(csv&&k==='unitcost')&&!columns.includes(k))||(!csv&&columns.length!==expected.length))
    throw new Error('Check the template headings. Expected '+(store?bar:kitchen).join(', ')+'.');
  if(!lines.length) throw new Error('Enter your stock on the '+sheetName(store)+' sheet. The example is for reference only.');
  if(lines.length>500) throw new Error('Import up to 500 rows at once.');
  const seen=new Map<string,number>();
  const errors:string[]=[];
  const rows:OpeningStockRow[]=[];
  for(const {number,cells} of lines){
    const read=(key:string)=>cells[columns.indexOf(key)]||'';
    const name=read('itemname'),baseUnit=store?'bottle':read('unit');
    const key=name.toLowerCase();
    const error=(message:string)=>errors.push('Row '+number+' · '+message);
    if(cells.length>columns.length || (csv&&cells.length!==columns.length)) error('Unexpected column count.');
    if(!name||name.length>140||!baseUnit||baseUnit.length>24)error('Check item name (1–140 characters) and unit (1–24).');
    if(seen.has(key))error('Duplicate item from row '+seen.get(key)+'.');
    seen.set(key,number);
    function numeric(field:string,label:string,min:number,max:number,scale=0) {
      const raw=read(field);
      const n=Number(raw);
      if(!/^\d+(\.\d+)?$/.test(raw)||n<min||n>max||(raw.split('.')[1]?.replace(/0+$/,'').length||0)>scale)
        error(label+' requires '+(scale?'a number with up to '+scale+' decimal places':'a whole number')+' from '+min+' to '+max+'.');
      return n;
    }
    const quantity=store?numeric('openingbottles','Opening bottles',1,999999999999):numeric('openingquantity','Quantity',0.000001,999999999999.9999,6);
    const unitCost=store||read('unitcost')?numeric(store?'purchaserate':'unitcost','Cost',0,9999999999.9999,4):undefined;
    const bottleMl=store?numeric('bottlesizeml','Bottle size',1,100000):undefined;
    const minimumBottles=store?numeric('minimumbottles','Minimum bottles',0,2147483647):undefined;
    const master=masters.find(m=>m.name.trim().toLowerCase()===key);
    if(master){
      if(!master.active)error('Reactivate this item before importing.');
      if(master.has_history)error('This branch already has stock history for '+name+'.');
      if((master.bottle_ml??undefined)!==bottleMl||master.base_unit.toLowerCase()!==baseUnit.toLowerCase())error('Area, unit or capacity differs from the existing item.');
      if(store&&master.minimum_bottles!==minimumBottles)error('Existing minimum is '+master.minimum_bottles+'. Edit the item first to change it.');
    }
    rows.push({rowNumber:number,name,baseUnit,quantity,unitCost,bottleMl,minimumBottles});
  }
  return {rows,errors};
}
