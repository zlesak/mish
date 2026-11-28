// The listing route without the header user menu: what a route costs when the menu loads only on first open (W8).
import ListingPage from './ListingPage';

export default function ListingPagePlain() {
  return <ListingPage withUserMenu={false} />;
}
