# Site Viewer Export for SketchUp (2017+)
# Exports the active model as a .glb file for the iPad Site Viewer web app.
# Keeps: tags (layers) per mesh, scenes (camera + hidden tags + active section),
# section planes, materials (colors), edges.
#
# Install: copy this file into the SketchUp Plugins folder, restart SketchUp.
# Use: Extensions > Site Viewer > Export for iPad (.glb)

require 'sketchup.rb'
require 'json'

module SiteViewerExport
  INCH_TO_M = 0.0254

  class Exporter
    attr_reader :dims, :texts, :guides
    def initialize(model)
      @model = model
      @buckets = {}      # [tags_key, mat_key] => {pos:[], nrm:[], idx:[]}
      @edge_buckets = {} # tags_key => {pos:[], idx:[]}
      @materials = {}    # mat_key => {color:[r,g,b,a], name:}
      @sections = []
      @dims = []
      @texts = []
      @guides = []
      @face_count = 0
    end

    # SketchUp Z-up inches -> glTF Y-up meters
    def conv(pt)
      [pt.x.to_f * INCH_TO_M, pt.z.to_f * INCH_TO_M, -pt.y.to_f * INCH_TO_M]
    end

    def conv_vec(v)
      [v.x.to_f, v.z.to_f, -v.y.to_f]
    end

    def tag_name(ent)
      l = ent.layer
      return nil if l.nil? || l == @model.layers[0]
      l.name
    end

    def mat_info(mat)
      return ['__default', [0.86, 0.86, 0.84, 1.0], 'Default'] if mat.nil?
      c = mat.color
      a = mat.respond_to?(:alpha) ? mat.alpha.to_f : 1.0
      [mat.name, [c.red / 255.0, c.green / 255.0, c.blue / 255.0, a], mat.display_name]
    end

    def run
      walk(@model.entities, Geom::Transformation.new, [], nil)
      [build_glb, @face_count]
    end

    def walk(entities, tr, tags, inherited_mat)
      entities.each do |e|
        next if e.respond_to?(:hidden?) && e.hidden?
        case e
        when Sketchup::Face
          add_face(e, tr, tags + [tag_name(e)].compact, inherited_mat)
        when Sketchup::Edge
          next if e.soft? || e.smooth?
          next unless e.faces.size != 2 || !coplanar?(e)
          add_edge(e, tr, tags + [tag_name(e)].compact)
        when Sketchup::Group, Sketchup::ComponentInstance
          defn = e.respond_to?(:definition) ? e.definition : e.entities.parent
          t = tags + [tag_name(e)].compact
          walk(defn.entities, tr * e.transformation, t, e.material || inherited_mat)
        when Sketchup::SectionPlane
          add_section(e, tr)
        when Sketchup::DimensionLinear
          add_dim_linear(e, tr, tags + [tag_name(e)].compact)
        when Sketchup::DimensionRadial
          add_dim_radial(e, tr, tags + [tag_name(e)].compact)
        when Sketchup::Text
          add_text(e, tr, tags + [tag_name(e)].compact)
        when Sketchup::ConstructionLine
          add_guide(e, tr, tags + [tag_name(e)].compact)
        end
      end
    end

    def coplanar?(edge)
      f1, f2 = edge.faces
      f1.normal.parallel?(f2.normal)
    end

    def key_for_tags(tags)
      tags.uniq.sort.join("\u0001")
    end

    def add_face(face, tr, tags, inherited_mat)
      @face_count += 1
      mat = face.material || face.back_material || inherited_mat
      mkey, color, mname = mat_info(mat)
      @materials[mkey] ||= { color: color, name: mname }
      b = (@buckets[[key_for_tags(tags), mkey]] ||= { pos: [], nrm: [], idx: [], tags: tags.uniq.sort, mat: mkey })
      mesh = face.mesh(0)
      flip = tr.xaxis.cross(tr.yaxis).dot(tr.zaxis) < 0
      n = face.normal.transform(tr)
      n.normalize! if n.length > 0
      nv = conv_vec(n)
      base = b[:pos].size / 3
      (1..mesh.count_points).each do |i|
        b[:pos].concat(conv(mesh.point_at(i).transform(tr)))
        b[:nrm].concat(nv)
      end
      mesh.polygons.each do |poly|
        ids = poly.map { |i| i.abs - 1 + base }
        next if ids.size < 3
        (1...(ids.size - 1)).each do |k|
          tri = [ids[0], ids[k], ids[k + 1]]
          tri = [tri[0], tri[2], tri[1]] if flip
          b[:idx].concat(tri)
        end
      end
    end

    def add_edge(edge, tr, tags)
      b = (@edge_buckets[key_for_tags(tags)] ||= { pos: [], idx: [], tags: tags.uniq.sort })
      base = b[:pos].size / 3
      b[:pos].concat(conv(edge.start.position.transform(tr)))
      b[:pos].concat(conv(edge.end.position.transform(tr)))
      b[:idx].concat([base, base + 1])
    end

    def add_section(sp, tr)
      a, b, c, d = sp.get_plane
      origin = Geom::Point3d.new(-a * d, -b * d, -c * d).transform(tr)
      normal = Geom::Vector3d.new(a, b, c).transform(tr)
      normal.normalize!
      @sections << {
        'name' => (sp.name.to_s.empty? ? "Section #{@sections.size + 1}" : sp.name),
        'symbol' => (sp.respond_to?(:symbol) ? sp.symbol : ''),
        'id' => sp.entityID,
        'point' => conv(origin),
        'normal' => conv_vec(normal),
        'active' => sp.active?
      }
    end

    def dim_text(d, fallback_len)
      t = d.text.to_s
      t = Sketchup.format_length(fallback_len).to_s if t.empty? && fallback_len
      t.gsub(/<>/) { fallback_len ? Sketchup.format_length(fallback_len).to_s : '' }
    end

    # Linear dimension: measured points a/b, offset vector to the dimension line, displayed text
    def add_dim_linear(d, tr, tags)
      s = d.start; e = d.end
      sp = s.is_a?(Array) ? s[1] : s
      ep = e.is_a?(Array) ? e[1] : e
      return unless sp.is_a?(Geom::Point3d) && ep.is_a?(Geom::Point3d)
      off = d.offset_vector.transform(tr)
      a = sp.transform(tr); b = ep.transform(tr)
      len = a.distance(b)
      txt = dim_text(d, len)
      auto = d.text.to_s.empty? || d.text.to_s.include?('<>') || d.text.to_s == Sketchup.format_length(len).to_s ||
             d.text.to_s.gsub(/[^0-9.]/, '').to_f.round(3) == (len.to_f * 25.4).round(3) ||
             d.text.to_s.gsub(/[^0-9.]/, '').to_f.round(3) == len.to_f.to_mm.round(0)
      @dims << {
        'type' => 'linear', 'tags' => tags.uniq.sort,
        'a' => conv(a), 'b' => conv(b), 'off' => conv(off),
        'text' => txt, 'len' => len.to_f * INCH_TO_M, 'auto' => auto
      }
    rescue StandardError => ex
      puts "Site Viewer: dimension skipped: #{ex.message}"
    end

    # Radial/diameter dimension: leader polyline and text
    def add_dim_radial(d, tr, tags)
      pts = d.leader_points.map { |p| conv(p.transform(tr)) }
      @dims << { 'type' => 'radial', 'tags' => tags.uniq.sort, 'leader' => pts, 'text' => dim_text(d, nil) }
    rescue StandardError => ex
      puts "Site Viewer: dimension skipped: #{ex.message}"
    end

    # Leader text (callouts): anchor point, leader vector, text
    def add_text(t, tr, tags)
      return unless t.has_leader?
      p = t.point.transform(tr)
      v = t.vector.transform(tr)
      @texts << { 'tags' => tags.uniq.sort, 'point' => conv(p), 'vec' => conv(v), 'text' => t.text.to_s, 'leader' => t.display_leader? }
    rescue StandardError => ex
      puts "Site Viewer: text skipped: #{ex.message}"
    end

    # Guide lines (construction lines), often used as grid lines
    def add_guide(g, tr, tags)
      p = g.position.transform(tr)
      dir = g.direction.transform(tr); dir.normalize!
      @guides << { 'tags' => tags.uniq.sort, 'point' => conv(p), 'dir' => conv_vec(dir),
                   'start' => (g.start ? conv(g.start.transform(tr)) : nil), 'end' => (g.end ? conv(g.end.transform(tr)) : nil) }
    rescue StandardError => ex
      puts "Site Viewer: guide skipped: #{ex.message}"
    end

    def active_section_id
      found = nil
      find = lambda do |ents|
        ents.each do |e|
          if e.is_a?(Sketchup::SectionPlane) && e.active?
            found = e.entityID
          elsif e.is_a?(Sketchup::Group) || e.is_a?(Sketchup::ComponentInstance)
            find.call(e.definition.entities) if e.respond_to?(:definition)
          end
          return if found
        end
      end
      find.call(@model.entities)
      found
    end

    def camera_json(cam)
      {
        'eye' => conv(cam.eye), 'target' => conv(cam.target),
        'up' => conv_vec(cam.up), 'perspective' => cam.perspective?,
        'fov' => (cam.perspective? ? cam.fov : nil),
        'height' => (cam.perspective? ? nil : cam.height.to_f * INCH_TO_M)
      }
    end

    def scenes_json
      pages = @model.pages
      return [] if pages.count == 0
      orig_page = pages.selected_page
      orig_cam = Sketchup::Camera.new(@model.active_view.camera.eye, @model.active_view.camera.target, @model.active_view.camera.up)
      opts = @model.options['PageOptions']
      orig_trans = opts['TransitionTime'] rescue nil
      opts['TransitionTime'] = 0.0 rescue nil
      out = pages.map do |p|
        sec = nil
        if p.use_section_planes?
          begin
            pages.selected_page = p
            sec = active_section_id
          rescue StandardError
            sec = nil
          end
        end
        {
          'name' => p.name,
          'camera' => (p.use_camera? ? camera_json(p.camera) : nil),
          'hiddenTags' => (p.use_hidden_layers? ? p.layers.map(&:name) : nil),
          'section' => sec
        }
      end
      pages.selected_page = orig_page if orig_page
      @model.active_view.camera = orig_cam
      opts['TransitionTime'] = orig_trans if orig_trans
      out
    rescue StandardError => e
      puts "Site Viewer: scenes export failed: #{e.message}"
      []
    end

    def build_glb
      bin = ''.b
      buffer_views = []
      accessors = []
      meshes = []
      nodes = []
      gl_mats = []
      mat_index = {}

      @materials.each do |k, m|
        mat_index[k] = gl_mats.size
        gl_mats << {
          'name' => m[:name],
          'pbrMetallicRoughness' => { 'baseColorFactor' => m[:color], 'metallicFactor' => 0.0, 'roughnessFactor' => 0.9 },
          'doubleSided' => true,
          'alphaMode' => (m[:color][3] < 0.999 ? 'BLEND' : 'OPAQUE')
        }
      end
      edge_mat = gl_mats.size
      gl_mats << { 'name' => '__edges', 'pbrMetallicRoughness' => { 'baseColorFactor' => [0.1, 0.1, 0.12, 1.0] } }

      add_view = lambda do |data, target|
        bin << ("\0" * ((4 - bin.bytesize % 4) % 4))
        off = bin.bytesize
        bin << data
        buffer_views << { 'buffer' => 0, 'byteOffset' => off, 'byteLength' => data.bytesize, 'target' => target }
        buffer_views.size - 1
      end
      add_vec3 = lambda do |arr|
        v = add_view.call(arr.pack('e*'), 34962)
        mins = [0, 1, 2].map { |i| arr.each_slice(3).map { |p| p[i] }.min }
        maxs = [0, 1, 2].map { |i| arr.each_slice(3).map { |p| p[i] }.max }
        accessors << { 'bufferView' => v, 'componentType' => 5126, 'count' => arr.size / 3, 'type' => 'VEC3', 'min' => mins, 'max' => maxs }
        accessors.size - 1
      end
      add_nrm = lambda do |arr|
        v = add_view.call(arr.pack('e*'), 34962)
        accessors << { 'bufferView' => v, 'componentType' => 5126, 'count' => arr.size / 3, 'type' => 'VEC3' }
        accessors.size - 1
      end
      add_idx = lambda do |arr|
        v = add_view.call(arr.pack('V*'), 34963)
        accessors << { 'bufferView' => v, 'componentType' => 5125, 'count' => arr.size, 'type' => 'SCALAR' }
        accessors.size - 1
      end

      @buckets.each_value do |b|
        next if b[:idx].empty?
        prim = {
          'attributes' => { 'POSITION' => add_vec3.call(b[:pos]), 'NORMAL' => add_nrm.call(b[:nrm]) },
          'indices' => add_idx.call(b[:idx]), 'material' => mat_index[b[:mat]], 'mode' => 4
        }
        meshes << { 'primitives' => [prim] }
        nodes << { 'name' => "faces", 'mesh' => meshes.size - 1, 'extras' => { 'tags' => b[:tags], 'kind' => 'faces' } }
      end
      @edge_buckets.each_value do |b|
        next if b[:idx].empty?
        prim = { 'attributes' => { 'POSITION' => add_vec3.call(b[:pos]) }, 'indices' => add_idx.call(b[:idx]), 'material' => edge_mat, 'mode' => 1 }
        meshes << { 'primitives' => [prim] }
        nodes << { 'name' => "edges", 'mesh' => meshes.size - 1, 'extras' => { 'tags' => b[:tags], 'kind' => 'edges' } }
      end

      units = { 0 => 'in', 1 => 'ft', 2 => 'mm', 3 => 'cm', 4 => 'm' }[@model.options['UnitsOptions']['LengthUnit']] || 'mm'
      meta = {
        'siteViewer' => 1,
        'title' => @model.title,
        'units' => units,
        'tags' => @model.layers.to_a.drop(1).map { |l| { 'name' => l.name, 'visible' => l.visible?, 'color' => [l.color.red, l.color.green, l.color.blue] } },
        'scenes' => scenes_json,
        'sections' => @sections,
        'dims' => @dims,
        'texts' => @texts,
        'guides' => @guides,
        'exportedAt' => Time.now.utc.strftime('%Y-%m-%dT%H:%M:%SZ')
      }

      bin << ("\0" * ((4 - bin.bytesize % 4) % 4))
      gltf = {
        'asset' => { 'version' => '2.0', 'generator' => 'SiteViewer SketchUp Exporter 1.2' },
        'scene' => 0,
        'scenes' => [{ 'nodes' => (0...nodes.size).to_a, 'extras' => meta }],
        'nodes' => nodes, 'meshes' => meshes, 'materials' => gl_mats,
        'accessors' => accessors, 'bufferViews' => buffer_views,
        'buffers' => [{ 'byteLength' => bin.bytesize }]
      }
      json = gltf.to_json.b
      json << (' ' * ((4 - json.bytesize % 4) % 4))
      total = 12 + 8 + json.bytesize + 8 + bin.bytesize
      out = ''.b
      out << ['glTF', 2, total].pack('a4VV')
      out << [json.bytesize, 0x4E4F534A].pack('VV') << json
      out << [bin.bytesize, 0x004E4942].pack('VV') << bin
      out
    end
  end

  def self.export(path = nil)
    model = Sketchup.active_model
    if path.nil?
      base = model.title.to_s.empty? ? 'model' : model.title
      dir = model.path.to_s.empty? ? nil : File.dirname(model.path)
      path = UI.savepanel('Export for iPad', dir, "#{base}.glb")
      return nil unless path
      path += '.glb' unless path.downcase.end_with?('.glb')
    end
    t0 = Time.now
    ex = Exporter.new(model)
    data, faces = ex.run
    File.open(path, 'wb') { |f| f.write(data) }
    msg = "Exported #{faces} faces, #{ex.dims.size} dimensions, #{ex.texts.size} labels, #{ex.guides.size} guides\n" \
          "#{(data.bytesize / 1048576.0).round(1)} MB in #{(Time.now - t0).round(1)} s\n#{path}"
    { 'path' => path, 'faces' => faces, 'dims' => ex.dims.size, 'texts' => ex.texts.size, 'guides' => ex.guides.size, 'bytes' => data.bytesize, 'message' => msg }
  end

  unless file_loaded?(__FILE__)
    menu = UI.menu('Extensions').add_submenu('Site Viewer')
    menu.add_item('Export for iPad (.glb)') do
      r = export
      UI.messagebox(r['message']) if r
    end
    file_loaded(__FILE__)
  end
end
