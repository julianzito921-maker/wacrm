import { cn } from '@/lib/utils';

/** Avatares listos (Leona usa ilustraciones; aquí emojis, sin archivos). */
export const AVATARES = ['🦁', '🐯', '🦊', '🐱', '🐼', '🦉', '🐨', '🐰', '👩🏻‍💼', '👨🏻‍💼', '💄', '🌸'];

/** Avatar de un agente: «emoji:🦁», un enlace https o la inicial del nombre. */
export function AvatarAgente({ avatar, nombre, className }: { avatar: string | null; nombre: string; className?: string }) {
  const base = 'bg-primary/15 inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full';
  if (avatar?.startsWith('emoji:')) {
    return <span className={cn(base, 'text-lg', className)}>{avatar.slice(6)}</span>;
  }
  if (avatar?.startsWith('https://')) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={avatar} alt={nombre} className={cn(base, 'object-cover', className)} />;
  }
  return <span className={cn(base, 'text-sm font-semibold', className)}>{(nombre || 'A').slice(0, 1).toUpperCase()}</span>;
}
