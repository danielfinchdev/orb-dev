import { PRODUCT } from '../../shared/product.mjs';
import { cn } from '@/lib/utils.js';

// The product's wordmark ORB·E, drawn its own way in each theme (splash.css and app.css .wordmark): spaced capitals with
// a dot of the theme's colour in Orb, a techno one underlined in Vaporwave… `size="lg"` is the big one of the loading
// screen. The same markup is written by hand in index.html so the first paint shows it before any script runs.
export function Wordmark({ size = 'md', testId = 'wordmark', className }) {
  return (
    <div className={cn('wordmark', size === 'lg' && 'wordmark-lg', className)} role="img" aria-label={PRODUCT.assistant} data-testid={testId}>
      <span className="wordmark-orb" aria-hidden="true">ORB</span><span className="wordmark-dot" aria-hidden="true" /><span className="wordmark-e" aria-hidden="true">E</span>
    </div>
  );
}
