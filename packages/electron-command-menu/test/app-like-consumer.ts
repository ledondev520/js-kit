import type { AppLike, MenuLike } from '../dist/index.js';

type ElectronAppShape = {
  dock: { setMenu(menu: MenuLike): void } | null | undefined;
};

const electronApp = {} as ElectronAppShape;
const app: AppLike = electronApp;
void app;
