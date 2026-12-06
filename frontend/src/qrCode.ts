// Small byte-mode QR encoder for versions 4-L and 5-L. Keeping the encoder local
// avoids sending a table's bearer URL to an external QR image service.
const mul=(x:number,y:number)=>{let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11d);z^=((y>>>i)&1)*x;}return z;};
const divisor=(degree:number)=>{const result=new Array<number>(degree).fill(0);result[degree-1]=1;let root=1;for(let i=0;i<degree;i++){for(let j=0;j<degree;j++){result[j]=mul(result[j],root);if(j+1<degree)result[j]^=result[j+1];}root=mul(root,2);}return result;};
const remainder=(data:number[],degree:number)=>{const div=divisor(degree),out=new Array<number>(degree).fill(0);for(const byte of data){const factor=byte^out.shift()!;out.push(0);for(let i=0;i<degree;i++)out[i]^=mul(div[i],factor);}return out;};
export function qrMatrix(text:string):boolean[][]{
  const bytes=[...new TextEncoder().encode(text)];const version=bytes.length<=78?4:5;const dataCount=version===4?80:108,eccCount=version===4?20:26;
  if(bytes.length>106)throw new Error('This table link is too long for a QR code.');
  const bits:number[]=[];const append=(value:number,count:number)=>{for(let i=count-1;i>=0;i--)bits.push((value>>>i)&1);};
  append(4,4);append(bytes.length,8);bytes.forEach(b=>append(b,8));for(let i=0;i<Math.min(4,dataCount*8-bits.length);i++)bits.push(0);while(bits.length%8)bits.push(0);
  const data:number[]=[];for(let i=0;i<bits.length;i+=8)data.push(bits.slice(i,i+8).reduce((a,b)=>(a<<1)|b,0));for(let pad=0;data.length<dataCount;pad++)data.push(pad%2?0x11:0xec);
  const codewords=[...data,...remainder(data,eccCount)];const size=version*4+17;const matrix=Array.from({length:size},()=>Array<boolean>(size).fill(false));const fn=Array.from({length:size},()=>Array<boolean>(size).fill(false));
  const set=(x:number,y:number,value:boolean)=>{if(x>=0&&y>=0&&x<size&&y<size){matrix[y][x]=value;fn[y][x]=true;}};
  const finder=(cx:number,cy:number)=>{for(let dy=-1;dy<=7;dy++)for(let dx=-1;dx<=7;dx++){const x=cx+dx,y=cy+dy;const on=dx>=0&&dx<=6&&dy>=0&&dy<=6&&(dx===0||dx===6||dy===0||dy===6||(dx>=2&&dx<=4&&dy>=2&&dy<=4));set(x,y,on);}};
  finder(0,0);finder(size-7,0);finder(0,size-7);
  for(let i=8;i<size-8;i++){set(i,6,i%2===0);set(6,i,i%2===0);}
  const align=(cx:number,cy:number)=>{for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(cx+dx,cy+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);};
  const positions=version===4?[6,26]:[6,30];for(const x of positions)for(const y of positions)if(!(x===6&&y===6)&&!(x===6&&y===size-7)&&!(x===size-7&&y===6))align(x,y);
  // Reserve the format-information cells and the fixed dark module.
  for(let i=0;i<15;i++){
    const a=i<6?[8,i]:i<8?[8,i+1]:i===8?[7,8]:[14-i,8];
    const b=i<8?[size-1-i,8]:[8,size-15+i];
    set(a[0],a[1],false);set(b[0],b[1],false);
  }
  set(8,size-8,true);
  let bitIndex=0;for(let right=size-1;right>=1;right-=2){if(right===6)right--;for(let vert=0;vert<size;vert++){const y=((right+1)&2)===0?size-1-vert:vert;for(let j=0;j<2;j++){const x=right-j;if(fn[y][x])continue;let bit=bitIndex<codewords.length*8?((codewords[bitIndex>>>3]>>>(7-(bitIndex&7)))&1)!==0:false;bitIndex++;if((x+y)%2===0)bit=!bit;matrix[y][x]=bit;}}}
  const formatData=(1<<3)|0;let rem=formatData<<10;for(let i=14;i>=10;i--)if((rem>>>i)&1)rem^=0x537<<(i-10);const format=((formatData<<10)|rem)^0x5412;
  const formatBit=(i:number)=>(format>>>i)&1?true:false;
  for(let i=0;i<=5;i++)set(8,i,formatBit(i));set(8,7,formatBit(6));set(8,8,formatBit(7));set(7,8,formatBit(8));for(let i=9;i<15;i++)set(14-i,8,formatBit(i));
  for(let i=0;i<8;i++)set(size-1-i,8,formatBit(i));for(let i=8;i<15;i++)set(8,size-15+i,formatBit(i));set(8,size-8,true);
  return matrix;
}
export function qrSvgData(text:string):string{const m=qrMatrix(text),quiet=4,size=m.length+quiet*2,rects:string[]=[];for(let y=0;y<m.length;y++)for(let x=0;x<m.length;x++)if(m[y][x])rects.push(`<rect x="${x+quiet}" y="${y+quiet}" width="1" height="1"/>`);return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><g fill="black">${rects.join('')}</g></svg>`;}
