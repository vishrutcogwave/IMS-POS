import { renderStyledLines } from './renderer.mjs';

export async function imsWindowsPrint(device, job, copy, request = fetch) {
  const lines = renderStyledLines(job);
  if (lines.length > 300 || lines.some(line => line.text.length > 200)) {
    return { status: 'FAILED', error: 'This ticket exceeds the Windows bridge receipt limits.' };
  }
  try {
    const response = await request('http://127.0.0.1:' + device.port + '/api/bridge/print', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Key': device.key },
      body: JSON.stringify({
        jobId: 1,
        jobKey: ['hearth', job.id, ...(device.targetKey ? [device.targetKey] : []), copy].join(':'),
        platform: 'WINDOWS',
        ...(device.printerName ? { printerName: device.printerName } : {}),
        paperWidth: Number(job.paper_width) === 58 ? 'MM58' : 'MM80',
        // Older bridges ignore these fields and still receive their text fallback.
        document: {
          type: 'SALE_RECEIPT', lines,
          ...(job.document_type?.startsWith('BILL') ? { billType: job.document_type, bill: job.payload } : {}),
        },
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(18000),
    });
    if ([400, 401, 403, 404, 413, 422].includes(response.status)) {
      const problem = await response.json().catch(() => ({}));
      return { status: 'FAILED', error: problem.message || 'Windows bridge rejected the request. Check the key, port and receipt limits.' };
    }
    if (response.ok && (await response.json()).success === true) {
      return { status: 'PRINTED', error: '' };
    }
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') {
      return { status: 'FAILED', error: 'Windows bridge is unreachable. Start the tray app and check its port.' };
    }
  }
  return { status: 'UNCERTAIN', error: 'Windows bridge did not confirm acceptance. Check the printer before retrying.' };
}
