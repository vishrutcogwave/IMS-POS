import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ImagePlus, Link2, LoaderCircle, Save, Trash2 } from 'lucide-react';
import { api } from './api';
import type { CustomerPageContent } from './types';
import { Button, Field, LoadError, Loading } from './ui';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function checkSocialUrl(value: string, domain: string) {
  if (!value.trim()) return '';
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && (url.hostname === domain || url.hostname.endsWith(`.${domain}`)) && !url.username && !url.password
      ? '' : `Enter a secure ${domain} link.`;
  } catch { return `Enter a valid ${domain} link.`; }
}

export function CustomerPageMaster({ outletId, outletName }: { outletId: string; outletName: string }) {
  const [content, setContent] = useState<CustomerPageContent>();
  const [instagramUrl, setInstagramUrl] = useState('');
  const [facebookUrl, setFacebookUrl] = useState('');
  const [whatsappUrl, setWhatsappUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const load = async () => {
    setLoading(true); setError('');
    try {
      const value = await api.customerPage(outletId);
      setContent(value); setInstagramUrl(value.instagramUrl || ''); setFacebookUrl(value.facebookUrl || ''); setWhatsappUrl(value.whatsappUrl || '');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Customer page settings could not be loaded.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [outletId]);

  const saveLinks = async (event: React.FormEvent) => {
    event.preventDefault();
    const instagramError = checkSocialUrl(instagramUrl, 'instagram.com');
    const facebookError = checkSocialUrl(facebookUrl, 'facebook.com');
    const whatsappError = checkWhatsAppUrl(whatsappUrl);
    if (instagramError || facebookError || whatsappError) { setError(instagramError || facebookError || whatsappError); return; }
    setBusy(true); setError(''); setNotice('');
    try { setContent(await api.saveCustomerPageLinks(outletId, instagramUrl.trim(), facebookUrl.trim(), whatsappUrl.trim())); setNotice('Customer page links saved.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Links could not be saved.'); }
    finally { setBusy(false); }
  };

  const addImage = async (file?: File) => {
    if (!file || !content) return;
    if (file.size >= MAX_IMAGE_BYTES) { setError('Choose an image smaller than 10 MB.'); return; }
    if (!['image/jpeg', 'image/png'].includes(file.type)) { setError('Choose a PNG or JPEG image.'); return; }
    if (content.images.length >= 5) { setError('You can add up to five images. Remove one to add another.'); return; }
    setBusy(true); setError(''); setNotice('');
    try { setContent(await api.uploadCustomerPageImage(outletId, file)); setNotice('Image added to the customer page.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Image upload failed.'); }
    finally { setBusy(false); }
  };

  const reorder = async (index: number, delta: -1 | 1) => {
    if (!content) return;
    const next = [...content.images]; const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setBusy(true); setError(''); setNotice('');
    try { setContent(await api.reorderCustomerPageImages(outletId, next.map(image => image.id))); setNotice('Image order updated.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Image order could not be updated.'); }
    finally { setBusy(false); }
  };

  const removeImage = async (id: string) => {
    setBusy(true); setError(''); setNotice('');
    try { setContent(await api.deleteCustomerPageImage(outletId, id)); setNotice('Image removed.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Image could not be removed.'); }
    finally { setBusy(false); }
  };

  if (loading && !content) return <section className="card"><Loading text="Loading customer page settings…" /></section>;
  return <section className="card customer-page-master">
    <div className="section-heading"><div><span className="eyebrow">GUEST EXPERIENCE</span><h2>Customer page</h2><p>Make the QR menu feel like your outlet, with a photo slider and direct social links.</p></div><span className="customer-page-outlet"><span className="customer-page-live-dot" />{outletName}</span></div>
    {error && <LoadError error={new Error(error)} retry={() => void load()} />}
    {notice && <div className="notice success" role="status"><Check size={17} />{notice}</div>}
    {content && <>
      <section className="customer-page-block">
        <div className="customer-page-block-heading"><span className="customer-page-block-icon"><ImagePlus size={18} /></span><div><h3>Featured photos</h3><p>Choose up to five images. Drag-free ordering is available with the arrow controls.</p></div><span className="customer-image-count">{content.images.length} / 5</span></div>
        {content.images.length > 0 ? <div className="customer-image-grid">{content.images.map((image, index) => <article className="customer-image-card" key={image.id}>
          <img src={api.customerPageImageUrl('preview', image.id, outletId)} alt={`${outletName} customer page preview ${index + 1}`} />
          <div className="customer-image-card-footer"><span><b>{String(index + 1).padStart(2, '0')}</b> Slider image</span><div className="customer-image-actions">
            <button type="button" aria-label={`Move image ${index + 1} up`} title="Move earlier" disabled={busy || index === 0} onClick={() => void reorder(index, -1)}><ArrowUp size={15} /></button>
            <button type="button" aria-label={`Move image ${index + 1} down`} title="Move later" disabled={busy || index === content.images.length - 1} onClick={() => void reorder(index, 1)}><ArrowDown size={15} /></button>
            <button type="button" className="remove" aria-label={`Remove image ${index + 1}`} title="Remove image" disabled={busy} onClick={() => void removeImage(image.id)}><Trash2 size={15} /></button>
          </div></div>
        </article>)}</div> : <div className="customer-page-empty"><ImagePlus size={23} /><span>No featured photos yet</span><small>Your slider appears here after you add a photo.</small></div>}
        <div className="customer-image-upload-row"><label className={`customer-image-upload ${busy || content.images.length >= 5 ? 'disabled' : ''}`}>
          {busy ? <LoaderCircle size={17} className="spin" /> : <ImagePlus size={17} />}{busy ? 'Saving image…' : content.images.length >= 5 ? 'Five images added' : 'Add a photo'}
          <input type="file" accept="image/png,image/jpeg" disabled={busy || content.images.length >= 5} onChange={event => { void addImage(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
        </label><span>PNG or JPEG · less than 10 MB each · visible to guests who open this outlet’s QR menu</span></div>
      </section>
      <form className="customer-page-block customer-social-form" onSubmit={event => void saveLinks(event)}>
        <div className="customer-page-block-heading"><span className="customer-page-block-icon"><Link2 size={18} /></span><div><h3>Social profiles</h3><p>Guests can open these profiles from the QR menu.</p></div></div>
        <div className="customer-social-fields">
          <Field label="Instagram link"><input type="url" inputMode="url" autoComplete="url" placeholder="https://www.instagram.com/yourrestaurant" value={instagramUrl} maxLength={500} onChange={event => setInstagramUrl(event.target.value)} /></Field>
          <Field label="Facebook link"><input type="url" inputMode="url" autoComplete="url" placeholder="https://www.facebook.com/yourrestaurant" value={facebookUrl} maxLength={500} onChange={event => setFacebookUrl(event.target.value)} /></Field>
          <Field label="WhatsApp link"><input type="url" inputMode="url" autoComplete="url" placeholder="https://wa.me/917760567070" value={whatsappUrl} maxLength={500} onChange={event => setWhatsappUrl(event.target.value)} /></Field>
        </div>
        <div className="customer-social-footer"><p>Use secure Instagram, Facebook, or WhatsApp links. Blank links stay hidden from guests.</p><Button type="submit" disabled={busy}><Save size={16} />{busy ? 'Saving…' : 'Save social links'}</Button></div>
      </form>
    </>}
  </section>;
}

function checkWhatsAppUrl(value: string) {
  if (!value.trim()) return '';
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && ['wa.me', 'whatsapp.com', 'www.whatsapp.com', 'api.whatsapp.com'].includes(url.hostname.toLowerCase()) && !url.username && !url.password
      ? '' : 'Enter a secure WhatsApp link from wa.me or whatsapp.com.';
  } catch { return 'Enter a valid WhatsApp URL.'; }
}
