import * as THREE from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'

/**
 * Merges static meshes that share a material into one mesh each, baking their transforms into
 * the geometry, so the scene draws in a handful of calls (phones are draw-call bound).
 *
 * - `deep` true: every mesh under `parent`, transforms relative to `parent` (a circuit).
 * - `deep` false: only the direct mesh children of `parent` (a car body, a wheel), leaving
 *   animated sub-groups alone.
 *
 * Returns the merged geometries for the caller to dispose.
 */
export function mergeMeshesByMaterial(parent: THREE.Object3D, deep: boolean): THREE.BufferGeometry[] {
  parent.updateMatrixWorld(true)
  const toParent = new THREE.Matrix4().copy(parent.matrixWorld).invert()
  const buckets = new Map<
    string,
    { material: THREE.Material; geos: THREE.BufferGeometry[]; meshes: THREE.Mesh[]; cast: boolean; receive: boolean }
  >()
  const visit = (obj: THREE.Object3D) => {
    if (!(obj instanceof THREE.Mesh) || Array.isArray(obj.material) || !obj.visible) return
    const material = obj.material as THREE.Material
    const src = obj.geometry as THREE.BufferGeometry
    const position = src.getAttribute('position')
    if (!position) return
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', position.clone())
    if (src.index) geo.setIndex(src.index.clone())
    const normal = src.getAttribute('normal')
    if (normal) geo.setAttribute('normal', normal.clone())
    else geo.computeVertexNormals()
    const uv = src.getAttribute('uv')
    geo.setAttribute('uv', uv ? uv.clone() : new THREE.BufferAttribute(new Float32Array(position.count * 2), 2))
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(toParent, obj.matrixWorld))
    const key = `${material.uuid}:${src.index ? 'i' : 'n'}`
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { material, geos: [], meshes: [], cast: false, receive: false }
      buckets.set(key, bucket)
    }
    bucket.geos.push(geo)
    bucket.meshes.push(obj)
    bucket.cast ||= obj.castShadow
    bucket.receive ||= obj.receiveShadow
  }
  if (deep) parent.traverse((o) => o !== parent && visit(o))
  else for (const child of [...parent.children]) visit(child)

  const merged: THREE.BufferGeometry[] = []
  for (const bucket of buckets.values()) {
    if (bucket.meshes.length < 2) {
      for (const g of bucket.geos) g.dispose()
      continue
    }
    const geometry = mergeGeometries(bucket.geos, false)
    for (const g of bucket.geos) g.dispose()
    if (!geometry) continue
    for (const mesh of bucket.meshes) mesh.removeFromParent()
    const mesh = new THREE.Mesh(geometry, bucket.material)
    mesh.castShadow = bucket.cast
    mesh.receiveShadow = bucket.receive
    parent.add(mesh)
    merged.push(geometry)
  }
  if (deep) {
    // Groups the merge emptied are dropped too.
    const empty: THREE.Object3D[] = []
    parent.traverse((obj) => {
      if (obj !== parent && obj.type === 'Group' && obj.children.length === 0) empty.push(obj)
    })
    for (const obj of empty) obj.removeFromParent()
  }
  return merged
}

/** Moves a group's children into `target`, keeping where they are (the group itself is removed). */
export function flattenInto(group: THREE.Object3D, target: THREE.Object3D): void {
  group.updateMatrix()
  for (const child of [...group.children]) {
    child.applyMatrix4(group.matrix)
    target.add(child)
  }
  group.removeFromParent()
}
