export type Rect = { x: number; y: number; width: number; height: number };
export type Point = { row: number; col: number };
export type Layout = Point & { width: number; height: number };
export type Size = { columns: number; rows: number };
export type Geometry = { body: Layout; press: Point; empty: boolean };

export function isInteger(value: unknown): value is number;
export function validBounds(box: Partial<Record<keyof Layout, unknown>> | undefined): box is Layout;
export function validRect(rect: Rect | undefined): rect is Rect;
export function sameRect(left: Rect | undefined, right: Rect | undefined): boolean;
export function screenBody(layout: Layout, rect: Rect): Layout | undefined;
export function bodyVisible(body: Layout, viewport: Size | undefined): boolean;
export function containsCell(layout: Layout, x: number, y: number): boolean;
export function coverageRect(domain: Geometry): Layout;
export function overlaps(left: Layout, right: Layout): boolean;
export function selectionPoint(domain: Geometry, event: { x?: unknown; y?: unknown }): Point;
export function clipColumns(body: Layout, columns: unknown): unknown;
