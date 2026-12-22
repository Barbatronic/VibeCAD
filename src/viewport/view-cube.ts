/**
 * Cube de navigation (coin inférieur gauche de la vue) : il tourne avec la caméra ; un clic sur
 * une face, une arête ou un coin oriente la vue dans cette direction (vue de face, vue d'une
 * arête, vue isométrique d'un coin). Conventions FreeCAD : Z vers le haut, la face « Face » regarde
 * vers −Y.
 *
 * Cube 2 × 2 × 2 aux arêtes chanfreinées : chaque facette est un morceau cliquable (6 faces,
 * 12 arêtes, 8 coins) et porte sa direction (i, j, k) ∈ {−1, 0, 1}³. L'éclairage suit la caméra :
 * la face regardée est la plus claire, le relief reste lisible sous tous les angles.
 */
import {
  AmbientLight,
  BufferGeometry,
  CanvasTexture,
  Color,
  CylinderGeometry,
  DirectionalLight,
  Float32BufferAttribute,
  EdgesGeometry,
  LineBasicMaterial,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  OrthographicCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three';
import type { ViewportPalette } from './colors';

/** Largeur des chanfreins, vus de face (le cube va de −1 à 1). */
const BEVEL = 0.3;

const FACE_NAMES: Record<string, string> = {
  '0,0,1': 'Dessus',
  '0,0,-1': 'Dessous',
  '0,-1,0': 'Face',
  '0,1,0': 'Arrière',
  '1,0,0': 'Droite',
  '-1,0,0': 'Gauche',
};

const AXES = { x: new Vector3(1, 0, 0), y: new Vector3(0, 1, 0), z: new Vector3(0, 0, 1) };
/** Longueur dessinée d'un axe, depuis le bord du cube, et écart entre l'axe et l'arête qu'il longe. */
const AXIS_LENGTH = 2.3;
const AXIS_GAP = 1.16;

export interface ViewCubePiece {
  dir: [number, number, number];
  mesh: Mesh<BufferGeometry, MeshLambertMaterial>;
  /** Centre de la facette. */
  center: Vector3;
  /** Nom des vues voisines (« Face », « Face + Dessus »…), pour l'infobulle. */
  label: string;
}

/** Sommets de la facette d'une direction : un carré (face), un rectangle (arête) ou un triangle (coin). */
function facet(dir: [number, number, number]): { geometry: BufferGeometry; center: Vector3 } {
  const inner = 1 - BEVEL;
  const points: Vector3[] = [];
  const free = [0, 1, 2].filter((a) => dir[a] === 0);
  for (const out of [0, 1, 2].filter((a) => dir[a] !== 0)) {
    for (let m = 0; m < 1 << free.length; m++) {
      const v = dir.map((d, a) => d * (a === out ? 1 : inner));
      free.forEach((a, i) => (v[a] = m & (1 << i) ? inner : -inner));
      points.push(new Vector3(v[0], v[1], v[2]));
    }
  }
  const center = points.reduce((s, q) => s.add(q), new Vector3()).divideScalar(points.length);
  const normal = new Vector3(...dir).normalize();
  // Sommets rangés autour du centre, dans le sens direct vu de l'extérieur.
  const u = points[0]!.clone().sub(center).normalize();
  const w = normal.clone().cross(u);
  const angle = (q: Vector3) => Math.atan2(q.clone().sub(center).dot(w), q.clone().sub(center).dot(u));
  points.sort((a, b) => angle(a) - angle(b));
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(points.flatMap((q) => [q.x, q.y, q.z]), 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(points.flatMap(() => [normal.x, normal.y, normal.z]), 3));
  geometry.setIndex(points.length === 3 ? [0, 1, 2] : [0, 1, 2, 0, 2, 3]);
  return { geometry, center };
}

/** Haut de l'écran pour une direction de vue : +Z, sauf vue de dessus (+Y) ou de dessous (−Y). */
export function viewUp(dir: [number, number, number]): Vector3 {
  if (dir[0] === 0 && dir[1] === 0) return new Vector3(0, dir[2] > 0 ? 1 : -1, 0);
  return new Vector3(0, 0, 1);
}

export class ViewCube {
  readonly scene = new Scene();
  readonly camera = new OrthographicCamera(-2.3, 2.3, 2.3, -2.3, 0.1, 20);
  readonly pieces: ViewCubePiece[] = [];
  private readonly axes: { dir: Vector3; rod: Mesh; letter: Sprite }[] = [];
  private readonly light = new DirectionalLight('#ffffff', 1.5);
  private hovered: ViewCubePiece | null = null;
  private readonly raycaster = new Raycaster();
  private colors = { face: new Color(), edge: new Color(), hover: new Color() };

  constructor(palette: ViewportPalette) {
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (let k = -1; k <= 1; k++) {
          if (!i && !j && !k) continue;
          const dir: [number, number, number] = [i, j, k];
          const { geometry, center } = facet(dir);
          const mesh = new Mesh(geometry, new MeshLambertMaterial());
          mesh.add(new LineSegments(new EdgesGeometry(geometry), new LineBasicMaterial({ transparent: true, opacity: 0.22 })));
          this.scene.add(mesh);
          const names = [
            [i, 0, 0],
            [0, j, 0],
            [0, 0, k],
          ]
            .filter((d) => d.some(Boolean))
            .map((d) => FACE_NAMES[d.join(',')]!);
          this.pieces.push({ dir, mesh, center, label: names.join(' + ') });
        }
    this.scene.add(new AmbientLight('#ffffff', 1.9), this.light, this.light.target);
    // Noms des faces, lisibles quand on regarde la face de l'extérieur, le haut de l'écran en haut.
    for (const [key, name] of Object.entries(FACE_NAMES)) {
      const n = new Vector3(...(key.split(',').map(Number) as [number, number, number]));
      const up = viewUp(key.split(',').map(Number) as [number, number, number]);
      const right = up.clone().cross(n);
      const label = new Mesh(new PlaneGeometry(2 - 2 * BEVEL, 2 - 2 * BEVEL), new MeshBasicMaterial({ transparent: true, depthWrite: false }));
      label.applyMatrix4(new Matrix4().makeBasis(right, up, n).setPosition(n.clone().multiplyScalar(1.004)));
      label.userData.name = name;
      label.renderOrder = 1;
      this.scene.add(label);
    }
    // Axes X, Y, Z : chacun longe une arête du cube, choisie selon la vue (voir `placeAxes`).
    (['x', 'y', 'z'] as const).forEach((axis) => {
      const rod = new Mesh(new CylinderGeometry(0.035, 0.035, AXIS_LENGTH, 12), new MeshBasicMaterial());
      rod.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), AXES[axis]);
      const letter = new Sprite(new SpriteMaterial());
      letter.scale.set(0.5, 0.5, 1);
      rod.userData.axis = letter.userData.axis = axis;
      this.scene.add(rod, letter);
      this.axes.push({ dir: AXES[axis], rod, letter });
    });
    this.setPalette(palette);
  }

  /** Couleurs selon le thème : faces claires (ou sombres) bien visibles sur le fond de la vue. */
  setPalette(palette: ViewportPalette): void {
    const dark = new Color(palette.background).getHSL({ h: 0, s: 0, l: 0 }).l < 0.5;
    this.colors = {
      face: new Color(dark ? '#56637a' : '#fbfcfe'),
      edge: new Color(dark ? '#465268' : '#d3dbe7'),
      hover: new Color(palette.sketchHover).lerp(new Color(dark ? '#1b2129' : '#ffffff'), 0.35),
    };
    const ink = dark ? '#f1f5fa' : '#27313f';
    for (const p of this.pieces) {
      p.mesh.material.color.copy(p === this.hovered ? this.colors.hover : p.dir.filter(Boolean).length === 1 ? this.colors.face : this.colors.edge);
      ((p.mesh.children[0] as LineSegments).material as LineBasicMaterial).color.set(ink);
    }
    const axisColor = { x: palette.axisX, y: palette.axisY, z: palette.axisZ };
    for (const o of this.scene.children) {
      if (o.userData.name) {
        const m = (o as Mesh).material as MeshBasicMaterial;
        m.map?.dispose();
        m.map = labelTexture(o.userData.name as string, ink);
        m.needsUpdate = true;
      }
      const axis = o.userData.axis as 'x' | 'y' | 'z' | undefined;
      if (axis && o instanceof Mesh) (o.material as MeshBasicMaterial).color.set(axisColor[axis]);
      if (axis && o instanceof Sprite) {
        o.material.map?.dispose();
        o.material.map = letterTexture(axis.toUpperCase(), axisColor[axis], palette.background);
        o.material.needsUpdate = true;
      }
    }
  }

  /** Oriente le cube comme la vue (direction de la caméra vers la cible, haut de l'écran). */
  sync(viewDir: Vector3, up: Vector3): void {
    this.camera.position.copy(viewDir).normalize().multiplyScalar(6);
    this.camera.up.copy(up);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    // Lumière au-dessus de l'épaule gauche de l'observateur.
    this.light.position.set(-2.2, 3, 5).applyQuaternion(this.camera.quaternion);
    this.placeAxes();
  }

  /**
   * Chaque axe longe l'arête du contour la plus basse à l'écran (la plus à gauche pour un axe
   * vertical) : il reste à côté du cube et ne barre aucune face. Vu en bout, il est caché.
   */
  private placeAxes(): void {
    const view = this.camera.position.clone().normalize();
    const right = new Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    for (const { dir, rod, letter } of this.axes) {
      rod.visible = letter.visible = Math.abs(dir.dot(view)) < 0.97;
      if (!rod.visible) continue;
      const vertical = Math.abs(dir.dot(up)) > Math.abs(dir.dot(right));
      const [s, t] = [new Vector3(dir.y, dir.z, dir.x), new Vector3(dir.z, dir.x, dir.y)];
      let side = new Vector3();
      let best = Infinity;
      for (const a of [-1, 1])
        for (const b of [-1, 1]) {
          const at = s.clone().multiplyScalar(a * AXIS_GAP).addScaledVector(t, b * AXIS_GAP);
          const [x, y] = [at.dot(right), at.dot(up)];
          const score = vertical ? x + 0.05 * y : y + 0.05 * x;
          if (score < best - 1e-6) [best, side] = [score, at];
        }
      rod.position.copy(side).addScaledVector(dir, AXIS_LENGTH / 2 - 1);
      letter.position.copy(side).addScaledVector(dir, AXIS_LENGTH - 1 + 0.26);
    }
  }

  /** Morceau sous un point du cube (coordonnées normalisées −1 → 1 dans son carré). */
  pick(ndc: { x: number; y: number }): ViewCubePiece | null {
    this.raycaster.setFromCamera(new Vector2(ndc.x, ndc.y), this.camera);
    const hit = this.raycaster.intersectObjects(
      this.pieces.map((p) => p.mesh),
      false,
    )[0];
    return hit ? (this.pieces.find((p) => p.mesh === hit.object) ?? null) : null;
  }

  /** Surligne le morceau survolé ; renvoie vrai si cela change l'image. */
  hover(piece: ViewCubePiece | null): boolean {
    if (piece === this.hovered) return false;
    const old = this.hovered;
    this.hovered = piece;
    if (old) old.mesh.material.color.copy(old.dir.filter(Boolean).length === 1 ? this.colors.face : this.colors.edge);
    if (piece) piece.mesh.material.color.copy(this.colors.hover);
    return true;
  }

  /** Position (coordonnées normalisées du carré) du centre d'un morceau : pour les tests. */
  project(dir: [number, number, number]): { x: number; y: number } {
    const piece = this.pieces.find((q) => q.dir.every((d, i) => d === dir[i]))!;
    const p = piece.center.clone().project(this.camera);
    return { x: p.x, y: p.y };
  }
}

function labelTexture(text: string, color: string): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let size = 150;
  do {
    ctx.font = `600 ${size}px system-ui, sans-serif`;
    size -= 6;
  } while (ctx.measureText(text).width > 480 && size > 40);
  ctx.fillText(text, 256, 264);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}

/** Lettre d'axe : la couleur de l'axe, cernée pour rester lisible sur la grille et sur le modèle. */
function letterTexture(letter: string, color: string, halo: string): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  ctx.font = '700 84px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 14;
  ctx.strokeStyle = halo;
  ctx.strokeText(letter, 64, 68);
  ctx.fillStyle = color;
  ctx.fillText(letter, 64, 68);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}
