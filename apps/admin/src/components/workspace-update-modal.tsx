import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import studioArtwork from '../assets/branding/logos/uni-inside-studio/Uni-Inside Complex.avif';

export function WorkspaceUpdateModal({ onClose }: { onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    const trigger = document.activeElement as HTMLElement | null;
    element?.showModal();
    return () => {
      element?.close();
      trigger?.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="workspace-update-modal"
      aria-labelledby="workspace-update-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="workspace-update-body">
        <button
          type="button"
          className="icon-button modal-close"
          aria-label="Tutup"
          onClick={onClose}
        >
          <X size={18} />
        </button>
        <img className="workspace-update-artwork" src={studioArtwork} alt="Uni-Inside Studio" />
        <h2 id="workspace-update-title">Pembaruan Workspace Studio</h2>
        <p>
          Workspace Studio sedang diperbarui untuk mendukung penyimpanan objek dan CDN yang lebih
          besar.
        </p>
        <button type="button" className="button secondary" onClick={onClose}>
          Kembali ke Workspace
        </button>
      </div>
    </dialog>
  );
}
