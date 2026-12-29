interface BrandLogoProps {
  size?: 'sm' | 'md' | 'lg';
}

export function BrandLogo({ size = 'md' }: BrandLogoProps) {
  const imgSize =
    size === 'sm' ? 'h-8 w-8 rounded-lg' : size === 'lg' ? 'h-12 w-12 rounded-2xl' : 'h-10 w-10 rounded-xl';
  const textSize = size === 'sm' ? 'text-base' : size === 'lg' ? 'text-2xl' : 'text-xl';

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <img
        src="/priwatch-logo.jpg"
        alt="Priwatch logo"
        className={`${imgSize} object-cover shadow-lg shadow-indigo-950/50 ring-1 ring-white/10`}
      />
      <span className={`font-semibold tracking-tight text-white ${textSize}`}>
        Pri<span className="text-indigo-400">watch</span>
      </span>
    </div>
  );
}
