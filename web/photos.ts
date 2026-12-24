// A photo keeps the space it was given. Nothing already on screen may move
// because a file arrived late, turned out a different shape or failed.
const unavailable =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#989ca1" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M2 2l20 20M10.4 10.4a2 2 0 1 1-2.8-2.8M13.5 13.5 6 21M18 12l3 3M3.6 3.6A2 2 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.6 0 1.1-.2 1.4-.6M21 15V5a2 2 0 0 0-2-2H9"/></svg>',
  );

const belowScreen = (photo: Element, scroller: Element) =>
  photo.getBoundingClientRect().top >= scroller.getBoundingClientRect().bottom;

function takeNaturalSize(photo: HTMLImageElement) {
  // Covers take their size from the frame around them.
  if (photo.hasAttribute("width") || photo.closest(".reader-cover")) return;
  photo.width = photo.naturalWidth;
  photo.height = photo.naturalHeight;
}

export function preparePhoto(photo: HTMLImageElement) {
  if (photo.dataset.photo) return;
  if (photo.complete && photo.naturalWidth) takeNaturalSize(photo);
  else photo.dataset.photo = "pending";
}

export async function showPhoto(photo: HTMLImageElement, scroller: Element) {
  if (photo.dataset.photo !== "pending") return;
  if (belowScreen(photo, scroller)) takeNaturalSize(photo);
  // Wait for the pixels, so the placeholder never gives way to a blank frame.
  await photo.decode().catch(() => {});
  if (photo.dataset.photo === "pending") photo.dataset.photo = "shown";
}

export function failPhoto(photo: HTMLImageElement, scroller: Element) {
  if (photo.dataset.photo === "failed") return;
  photo.dataset.photo = "failed";
  if (belowScreen(photo, scroller)) {
    photo.hidden = true;
    return;
  }
  photo.removeAttribute("role");
  photo.removeAttribute("tabindex");
  photo.src = unavailable;
}
