// Dumps entity model geometry for arbitrary model classes (vanilla or mod) to JSON.
// Works offline: no Fabric, no game launch - just the client jar on the classpath.
//
//   java -cp "26.3.jar;libs/*;mod.jar" DumpModModels.java com.example.ModModel
//   java -cp "..." DumpModModels.java out.json com.example.ModModel com.example.Other
//
// Output shape matches entityModels.json: {"<class>#main":{"tex":[w,h],"root":{...}}}

import java.io.PrintWriter;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.*;

public class DumpModModels {
    static Object get(Object o, String field) throws Exception {
        Class<?> c = o.getClass();
        while (c != null) {
            try {
                Field f = c.getDeclaredField(field);
                f.setAccessible(true);
                return f.get(o);
            } catch (NoSuchFieldException e) {
                c = c.getSuperclass();
            }
        }
        throw new NoSuchFieldException(field);
    }

    static String num(float f) {
        if (f == Math.rint(f)) return Integer.toString((int) f);
        String s = String.format(Locale.ROOT, "%.5f", f).replaceAll("0+$", "");
        return s.endsWith(".") ? s.substring(0, s.length() - 1) : s;
    }

    static void part(StringBuilder sb, Object p) throws Exception {
        Class<?> c = p.getClass();
        sb.append("{\"pose\":[");
        String[] pose = {"x", "y", "z", "xRot", "yRot", "zRot", "xScale", "yScale", "zScale"};
        for (int i = 0; i < pose.length; i++) sb.append(i > 0 ? "," : "").append(num(c.getField(pose[i]).getFloat(p)));
        sb.append("],\"visible\":").append(c.getField("visible").getBoolean(p));
        sb.append(",\"cubes\":[");
        List<?> cubes = (List<?>) get(p, "cubes");
        for (int i = 0; i < cubes.size(); i++) {
            if (i > 0) sb.append(',');
            Object[] polys = (Object[]) cubes.get(i).getClass().getField("polygons").get(cubes.get(i));
            sb.append('[');
            for (int j = 0; j < polys.length; j++) {
                if (j > 0) sb.append(',');
                Object[] verts = (Object[]) polys[j].getClass().getMethod("vertices").invoke(polys[j]);
                sb.append('[');
                for (int k = 0; k < verts.length; k++) {
                    Object v = verts[k];
                    if (k > 0) sb.append(',');
                    sb.append(num((float) get(v, "x"))).append(',').append(num((float) get(v, "y"))).append(',')
                      .append(num((float) get(v, "z"))).append(',').append(num((float) get(v, "u"))).append(',')
                      .append(num((float) get(v, "v")));
                }
                sb.append(']');
            }
            sb.append(']');
        }
        sb.append("],\"children\":{");
        Map<?, ?> children = (Map<?, ?>) get(p, "children");
        boolean first = true;
        for (Map.Entry<?, ?> e : children.entrySet()) {
            if (!first) sb.append(',');
            first = false;
            sb.append('"').append(e.getKey()).append("\":");
            part(sb, e.getValue());
        }
        sb.append("}}");
    }

    /** Every static method returning *LayerDefinition*: no-arg, or taking CubeDeformation / float. */
    static List<Method> layerMethods(Class<?> c) {
        List<Method> out = new ArrayList<>();
        for (Method m : c.getDeclaredMethods()) {
            if (!Modifier.isStatic(m.getModifiers())) continue;
            if (!m.getReturnType().getSimpleName().endsWith("LayerDefinition")) continue;
            if (m.getParameterCount() > 3) continue;
            boolean usable = true;
            for (Class<?> p : m.getParameterTypes()) {
                if (!isDefaultable(p)) { usable = false; break; }
            }
            if (usable) out.add(m);
        }
        out.sort(Comparator.comparing(DumpModModels::describe));
        return out;
    }

    /** Parameter types we can synthesise a harmless default for. */
    static boolean isDefaultable(Class<?> p) {
        return p == boolean.class || p == Boolean.class
            || p == int.class || p == Integer.class
            || p == float.class || p == Float.class
            || p.getSimpleName().equals("CubeDeformation");
    }

    /** Key suffix so overloads land on distinct keys, e.g. #createBodyLayer(CubeDeformation). */
    static String describe(Method m) {
        StringBuilder sb = new StringBuilder(m.getName());
        if (m.getParameterCount() > 0) {
            sb.append('(');
            Class<?>[] ps = m.getParameterTypes();
            for (int i = 0; i < ps.length; i++) {
                if (i > 0) sb.append(',');
                sb.append(ps[i].getSimpleName());
            }
            sb.append(')');
        }
        return sb.toString();
    }

    /** Build the single argument a one-parameter layer factory expects. */
    static Object defaultArg(Class<?> p) throws Exception {
        if (p == boolean.class || p == Boolean.class) return Boolean.FALSE;
        if (p == int.class || p == Integer.class) return 0;
        if (p == float.class || p == Float.class) return 0.0f;
        // CubeDeformation.NONE (a public static final field on the type)
        try {
            java.lang.reflect.Field f = p.getField("NONE");
            return f.get(null);
        } catch (NoSuchFieldException e) {
            return p.getConstructor(float.class).newInstance(0.0f);
        }
    }

    public static void main(String[] args) throws Exception {
        String outFile = null;
        List<String> classes = new ArrayList<>();
        for (String a : args) {
            if (outFile == null && (a.endsWith(".json") || a.equals("-"))) outFile = a;
            else classes.add(a);
        }
        StringBuilder sb = new StringBuilder("{");
        boolean first = true;
        for (String className : classes) {
            Class<?> c;
            try {
                c = Class.forName(className, true, DumpModModels.class.getClassLoader());
            } catch (Throwable t) {
                System.err.println("CANNOT LOAD " + className + ": " + t);
                continue;
            }
            List<Method> methods = layerMethods(c);
            if (methods.isEmpty()) {
                System.err.println("NO LAYER METHOD in " + className);
                continue;
            }
            for (Method m : methods) {
                Object layer;
                try {
                    Class<?>[] ps = m.getParameterTypes();
                    Object[] a = new Object[ps.length];
                    for (int pi = 0; pi < ps.length; pi++) a[pi] = defaultArg(ps[pi]);
                    layer = m.invoke(null, a);
                } catch (Throwable t) {
                    Throwable cause = t.getCause() == null ? t : t.getCause();
                    System.err.println("INVOKE FAILED " + className + "." + m.getName() + ": " + cause);
                    continue;
                }
                if (layer == null) {
                    System.err.println("NULL LAYER " + className + "." + m.getName());
                    continue;
                }
                Object material = get(layer, "material");
                Object root = layer.getClass().getMethod("bakeRoot").invoke(layer);
                if (!first) sb.append(',');
                first = false;
                String key = className + "#" + describe(m);
                sb.append('"').append(key).append("\":{\"tex\":[").append(get(material, "xTexSize")).append(',')
                  .append(get(material, "yTexSize")).append("],\"root\":");
                part(sb, root);
                sb.append('}');
                System.out.println("dumped " + key + " tex=" + get(material, "xTexSize") + "x" + get(material, "yTexSize"));
            }
        }
        sb.append('}');
        if (outFile == null || outFile.equals("-")) {
            System.out.println(sb);
        } else {
            try (PrintWriter w = new PrintWriter(outFile, "UTF-8")) {
                w.print(sb);
            }
            System.out.println("wrote " + (classes.size()) + " models to " + outFile);
        }
    }
}


